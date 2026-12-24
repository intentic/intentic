import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { mergeHeavyRules, type HeavyCommandOverrides } from "@intentic/constants/heavy-rules";
import { shellQuote } from "@intentic/sandbox-run/quote";
import { syncHookOutput } from "../run/harness/harness-hooks.testing.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { OOM_SCORE } from "../../workload/workload-class.js";
import type { SecretAccess } from "../../secrets/secret-access.js";
import { queueRunEnabled } from "../../workload/heavy-commands.js";
import { learnedSignatureOf } from "../../system/resources/queue/learned-lines.js";
import { turnProof } from "../../seams/workload-stamp.js";
import { type BashHookOptions, bashTmuxHooks, NO_PROMPTS, softTimeoutOf, withTerminalHandoff } from "./agent-terminals.js";
import { PIPESTATUS_TRAP } from "./pane/command-file.js";
import { backgroundJobOf, noteJobShell, settledBackgroundJobs } from "./jobs/background-jobs.js";

const SESSION = "3f2a9b1c-0000-0000-0000-000000000000";
const { conversations } = memoryFleet();

type Hooks = ReturnType<typeof bashTmuxHooks>;

const fire = async (hooks: Hooks, event: "PreToolUse" | "PostToolUse", fields: object) => {
    const hook = hooks[event]?.find((matcher) => matcher.matcher === "Bash")?.hooks[0];
    if (hook === undefined) {
        throw new Error(`no ${event} hook for Bash`);
    }
    // SAFETY: each event is handed the fields its half of the union carries.
    const input = { hook_event_name: event, tool_name: "Bash", tool_use_id: "tu-1", session_id: SESSION, transcript_path: "/tmp/t", cwd: WORKSPACE_ROOT, ...fields } as HookInput;
    return syncHookOutput(await hook(input, "tu-1", { signal: new AbortController().signal }));
};

// What the hook handed tmux-run: the call it rewrote, and every file it wrote in the run dir the call names.
const dirs: string[] = [];
const handedBy = async (hooks: Hooks, toolInput: unknown, agentId?: string) => {
    const specific = (await fire(hooks, "PreToolUse", { tool_input: toolInput, ...(agentId === undefined ? {} : { agent_id: agentId }) })).hookSpecificOutput;
    const updated = specific?.hookEventName === "PreToolUse" ? (specific.updatedInput ?? {}) : {};
    const command = String(updated["command"]);
    const dir = dirname((/ -f (\S+) /u.exec(command)?.[1] ?? "").replaceAll("'", ""));
    dirs.push(dir);
    const files: Record<string, string> = Object.fromEntries(readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf8")]));
    return { updated, command, dir, files, line: files["line"] ?? "" };
};
const handover = (toolInput: unknown, options: BashHookOptions = {}, agentId?: string) => handedBy(bashTmuxHooks(options), toolInput, agentId);
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

// The command's own file, as the pane runs it: behind the trap that records its last pipeline's statuses.
const script = (command: string): string => `${PIPESTATUS_TRAP}${command}\n`;
// The line the pane runs: stamped with the conversation, whatever hop it takes, then demoted, ranked for the OOM killer,
// with the prompts that wait for good turned off and nothing on stdin.
const lineOf = (dir: string, stamp = "", hop = ""): string =>
    `INTENTIC_AGENT_SESSION=${shellQuote(SESSION)} ${stamp}${hop}nice -n 19 ionice -c 2 -n 7 choom -n ${String(OOM_SCORE.command)} -- ${NO_PROMPTS}bash ${shellQuote(join(dir, "agent"))} </dev/null\n`;

// `pkill -f vite` matched its own call's command line and killed it: 161 results with no output and exit 144. With the
// command handed over by file, no argv carries it: nor the window name, nor the words the filter reads.
test("hands a command to tmux-run by file, so nothing it says is in any argv and it runs as written", async () => {
    const said = `pkill -f vite; rm -rf node_modules/.vite && echo 'a b'`;
    const { command, dir, files } = await handover({ command: said, description: "Kill Vite!" });
    expect(command).toBe(`/usr/local/bin/tmux-run -f ${shellQuote(join(dir, "line"))} agent-3f2a9b1c`);
    expect(dir).toStartWith(join(tmpdir(), "intentic-run-"));
    expect(files).toMatchObject({ line: lineOf(dir), agent: script(said), said, name: "kill-vite" });
    // #72: only an in-process subagent's call names its caller, for the output filter's repeat cache.
    expect(files).not.toHaveProperty("caller");
    expect((await handover({ command: said }, {}, "a8afce09da420285a")).files["caller"]).toBe("a8afce09da420285a");
});

test("env keys travel as sorted names, never values, and what is not a plain identifier is dropped", async () => {
    const { command, dir } = await handover({ command: "echo hi" }, { envKeys: ["PATH", "bad key", "1BAD", "A=B", "DISCORD_TOKEN"] });
    expect(command).toBe(`/usr/local/bin/tmux-run -e DISCORD_TOKEN -e PATH -f ${shellQuote(join(dir, "line"))} agent-3f2a9b1c`);
});

test("leaves a call with no command text, and one already wrapped, alone", async () => {
    expect(await fire(bashTmuxHooks(), "PreToolUse", { tool_input: { command: 42 } })).toEqual({});
    expect(await fire(bashTmuxHooks(), "PreToolUse", { tool_input: { command: "/usr/local/bin/tmux-run agent-x 'ls' run" } })).toEqual({});
});

test("signs the pane with the conversation that owns it, and drops an owner the shell would read", async () => {
    const owned = await handover({ command: "echo hi" }, { owner: "conv-1" });
    expect(owned.line).toBe(lineOf(owned.dir, `INTENTIC_TURN_OWNER=conv-1 INTENTIC_TURN_PROOF=${turnProof("conv-1")} `));
    const unsafe = await handover({ command: "echo hi" }, { owner: "conv;rm -rf /" });
    expect(unsafe.line).toBe(lineOf(unsafe.dir));
});

describe("an isolated turn's Bash", () => {
    const plan = {
        worktree: `${HISTORY_ROOT}/worktrees/abc`,
        root: WORKSPACE_ROOT,
        mirrors: ["intentic/node_modules"],
        overlays: `${HISTORY_ROOT}/overlays/abc`,
        fence: undefined,
    };

    // An env assignment is a shell construct: after nsenter it would be exec'd as a program name.
    test("joins the turn's namespace inside the tmux wrapper, with its words untouched and its stamp ahead of the hop", async () => {
        const anchor = { pid: 4321, cwd: WORKSPACE_ROOT, plan, dispose: () => {} };
        const { dir, line, files } = await handover({ command: "sed -i s/a/b/ x.ts" }, { isolation: { plan, anchor } });
        // PWD and OLDPWD go, whose daemon-side values would resolve relative paths outside the mirrors.
        expect(line).toBe(lineOf(dir, "", `nsenter --mount=/proc/4321/ns/mnt --wdns=${shellQuote("/work")} -- env -u PWD -u OLDPWD `));
        expect(files).toMatchObject({ agent: script("sed -i s/a/b/ x.ts"), said: "sed -i s/a/b/ x.ts" });
    });

    // Without CAP_SYS_ADMIN the mounts cannot be built, so paths are substituted instead.
    test.each([
        ["sed -i s/a/b/ /work/intentic/x.ts", `sed -i s/a/b/ ${plan.worktree}/intentic/x.ts`],
        // Dependency trees and the untracked state dir resolve to the main checkout; `.intentic/config` is tracked and moves.
        ["/work/intentic/node_modules/.bin/tsgo", "/work/intentic/node_modules/.bin/tsgo"],
        ["cat /work/.intentic/records/x.jsonl", "cat /work/.intentic/records/x.jsonl"],
        ["cat /work/.intentic/config/settings.json", `cat ${plan.worktree}/.intentic/config/settings.json`],
        // A deliberate door to the main tree, and a path that only looks like the root.
        ["diff /mnt/intentic-main/x /work/x", `diff /mnt/intentic-main/x ${plan.worktree}/x`],
        ["ls ./workspace", "ls ./workspace"],
    ])("without a namespace has its own tree's paths rewritten: %s", async (command, ran) => {
        const { dir, line, files } = await handover({ command }, { isolation: { plan } });
        expect(line).toBe(lineOf(dir));
        // The redirected line is what ran, so it is what the output filter is told.
        expect(files).toMatchObject({ agent: script(ran), said: ran });
    });
});

// Whether a program queues is judged as it starts (@intentic/constants heavy-hook.cjs, heavy-exec.cjs): the hook only hands
// every program of the line the table.
describe("the heavy table", () => {
    const heavy = (overrides: HeavyCommandOverrides = {}) => {
        const config = mergeHeavyRules(overrides);
        return () => Promise.resolve(config);
    };
    const offload = () => Promise.resolve({ "package-script": "runner-omen" });
    // Read back out of its INTENTIC_HEAVY assignment.
    const tableOf = (line: string): Record<string, unknown> => {
        const quoted = /INTENTIC_HEAVY=('(?:[^']|'\\'')*')/u.exec(line)?.[1] ?? "''";
        return JSON.parse(quoted.slice(1, -1).replaceAll(`'\\''`, "'")) as Record<string, unknown>;
    };
    const shellAt = ({ line, dir }: { readonly line: string; readonly dir: string }): number => line.indexOf(`bash ${shellQuote(join(dir, "agent"))}`);

    test("rides every line, between the demotion and the shell, with the kinds sent to a runner", async () => {
        const handed = await handover({ command: "git status" }, { heavy: heavy(), offload });
        const at = handed.line.indexOf("env INTENTIC_HEAVY=");
        expect(at).toBeGreaterThan(handed.line.indexOf("choom"));
        expect(at).toBeLessThan(shellAt(handed));
        expect(tableOf(handed.line)).toMatchObject({ rules: mergeHeavyRules(), queue: queueRunEnabled(), offload: { "package-script": "runner-omen" } });
    });

    test("still ranks heavy programs for the OOM killer with the queue switched off", async () => {
        const { line } = await handover({ command: "pnpm test" }, { heavy: heavy({ queue: false }) });
        expect(tableOf(line)).toMatchObject({ queue: false, klass: { oomScoreAdj: OOM_SCORE.heavy, nice: 19, lowIo: true } });
    });

    test("carries the owner's agent-writable rules as data, never as shell", async () => {
        const rule = { id: "x'; touch /tmp/pwned; '", pattern: String.raw`\bmake\b`, pool: "$(id)" };
        const { line } = await handover({ command: "make all" }, { heavy: heavy({ ruleEdits: [rule] }) });
        expect((tableOf(line)["rules"] as { rules: unknown[] }).rules[0]).toEqual(rule);
    });

    test("sends a line that resolved a secret to no runner, and has its file remove itself", async () => {
        const secrets: SecretAccess = { list: async () => [{ name: "TOKEN", value: "t0k3n", source: "sandbox" }], used: () => {}, release: async () => ({ ok: true }) };
        const said = `TOKEN={{secret:${"TOKEN"}}} pnpm test`;
        const { dir, line, files } = await handover({ command: said }, { secrets, heavy: heavy(), offload });
        expect(tableOf(line)).toMatchObject({ offload: {} });
        expect(files).toMatchObject({ agent: `rm -f -- ${shellQuote(join(dir, "agent"))}; ${script("TOKEN=t0k3n pnpm test")}`, said });
    });

    test("costs the command nothing when it cannot be read", async () => {
        const { dir, line } = await handover({ command: "pnpm test" }, { heavy: () => Promise.reject(new Error("nope")) });
        expect(line).toBe(lineOf(dir));
    });

    // (2026-11-25, the shinobi-society audit) A line that grew heavy outside the queue queues its next run.
    test("queues a line that peaked at a gibibyte or more before, at that price, and no other", async () => {
        const said = "python3 tools/gen.py --all 2>&1 | tail -40";
        const GIB = 1024 ** 3;
        const key = learnedSignatureOf(said, WORKSPACE_ROOT)?.key ?? "";
        const run = (peak: () => number | undefined) =>
            handover(
                { command: said },
                {
                    heavy: heavy(),
                    learned: {
                        learned: async (asked: string) => {
                            const peakBytes = peak();
                            return asked === key && peakBytes !== undefined ? { command: "python3 tools/gen.py --all", peakBytes, runs: 1 } : undefined;
                        },
                    },
                },
            );
        const heavier = await run(() => 3.5 * GIB);
        // Beside the line, where the daemon measures it by.
        expect(JSON.parse(heavier.files["signature"] ?? "{}")).toEqual({ key, command: "python3 tools/gen.py --all" });
        const queued = heavier.line.indexOf("/usr/local/bin/queue-run --pool learned --limit 2 ");
        if (queueRunEnabled()) {
            expect(queued).toBeGreaterThan(heavier.line.indexOf("env INTENTIC_HEAVY="));
            expect(queued).toBeLessThan(shellAt(heavier));
            expect(heavier.line).toContain(`--size 3584m --key ${shellQuote(key)} `);
        } else {
            expect(queued).toBe(-1);
        }
        const unreadable = (): never => {
            throw new Error("unreadable");
        };
        for (const peak of [() => undefined, () => 0.5 * GIB, unreadable]) {
            expect((await run(peak)).line).not.toContain("queue-run --pool learned");
        }
    });
});

// A call that asked for longer than the CLI's two-minute default used to come back at 110 s anyway (922 times in one
// week), and its agent then polled the log. A shorter timeout is waited on past its end, so the CLI's own kill still lands.
test("tmux-run waits as long as a call asked for less a margin, never past the turn's ceiling, and at least 110 s where no news follows", () => {
    const soft = (news: boolean, maxMs: number, ...asked: (number | undefined)[]) => asked.map((ms) => softTimeoutOf(ms, news, maxMs));
    expect(soft(true, 600_000, undefined, 1_000, 30_000, 115_000, 120_000, 300_000, 3_600_000)).toEqual([undefined, 20, 40, 125, 110, 290, 590]);
    expect(soft(false, 600_000, undefined, 1_000, 120_000, 300_000, 600_000)).toEqual([110, 110, 110, 290, 590]);
    expect(soft(true, 3_600_000, 1_800_000, 7_200_000)).toEqual([1790, 3590]);
});

test("a call that may wait in the queue is raised to the turn's ceiling, with room to return first; a short deadline is the caller's", async () => {
    const jobs = { conversationId: "conv-soft", profile: {}, conversations, news: () => undefined };
    const asked = async (timeout: number | undefined, options: BashHookOptions) => {
        const { updated, files } = await handover({ command: "cargo build", timeout }, options);
        return [updated["timeout"], files["wall"], files["soft"]];
    };
    expect(await asked(undefined, {})).toEqual([600_000, "590\n", "110\n"]);
    // A turn that hears news leaves tmux-run its own short wait.
    expect(await asked(undefined, { jobs })).toEqual([600_000, "590\n", undefined]);
    expect(await asked(1_800_000, { maxTimeoutMs: 3_600_000 })).toEqual([3_600_000, "3590\n", "1790\n"]);
    expect(await asked(5000, { maxTimeoutMs: 3_600_000 })).toEqual([5000, undefined, "110\n"]);
});

// A background job's pane must outlive the turn's CLI: `-b` is what stops tmux-run killing it when the turn's exit SIGTERMs
// the wrapper, and its dir is where the daemon reads the completion nobody is left to see.
test("a background command runs in a job's dir and is filed for the turn's ending to adopt; no other call is", async () => {
    const jobs = { conversationId: "conv-bg", profile: {}, conversations };
    const { command, dir, updated } = await handover({ command: "pnpm build", description: "Build the app", run_in_background: true }, { jobs });
    expect(dir).toStartWith(join(tmpdir(), "intentic-run-job-"));
    expect(command).toBe(`/usr/local/bin/tmux-run -b ${shellQuote(dir)} -f ${shellQuote(join(dir, "line"))} agent-3f2a9b1c`);
    expect(updated["run_in_background"]).toBe(true);
    noteJobShell(conversations, "tu-1", "bsh42");
    expect(backgroundJobOf(conversations, "conv-bg", "bsh42")?.dir).toBe(dir);
    // What tmux-run writes first; without it the settle would read the job as one that never ran.
    writeFileSync(join(dir, "cmd"), "pnpm build\n");
    expect(settledBackgroundJobs(conversations, "conv-bg").running).toMatchObject([{ dir, command: "pnpm build", label: "Build the app" }]);

    const ordinary = await handover({ command: "pnpm build" }, { jobs: { ...jobs, conversationId: "conv-bg-none" } });
    // With no conversation, a job that outlived the turn would have nobody to report to.
    const nobody = await handover({ command: "pnpm build", run_in_background: true });
    expect([ordinary.command, nobody.command].filter((call) => call.includes("-b "))).toEqual([]);
    expect(settledBackgroundJobs(conversations, "conv-bg-none")).toEqual({ running: [], unseen: [] });
});

describe("a foreground call that came back", () => {
    const jobsOf = (conversationId: string) => ({ conversationId, profile: {}, conversations });
    const told = async (hooks: Hooks, stdout: string): Promise<string> => {
        const specific = (await fire(hooks, "PostToolUse", { tool_input: {}, tool_response: { stdout, stderr: "" } })).hookSpecificOutput;
        return specific?.hookEventName === "PostToolUse" ? (specific.additionalContext ?? "") : "";
    };
    // A call that came back with the command still running, as tmux-run leaves its dir and says so.
    const overrun = async (jobs: BashHookOptions["jobs"], printed: string) => {
        const hooks = bashTmuxHooks({ jobs });
        const { dir } = await handedBy(hooks, { command: "npx eslint src/a.vue 2>&1 | tail -10", description: "Lint" });
        writeFileSync(join(dir, "cmd"), "npx eslint src/a.vue 2>&1 | tail -10\n");
        writeFileSync(join(dir, "out"), "");
        const note = await told(hooks, `${printed}\n--- command still running in tmux window lint · output so far: ${dir}/out`);
        return { dir, note, id: /background job (\S+?)[.:]/u.exec(note)?.[1] ?? "" };
    };

    // 170 times from 10-02 to 10-26 the agent was told to stop such a job with TaskStop by the sandbox's id, which the CLI
    // refuses before any hook can step in: the note names the `stop` tool.
    test("still running is filed as a job, under an id the agent can wait on or stop, that wakes the conversation", async () => {
        const { dir, id, note } = await overrun(jobsOf("conv-overrun"), "12 pass");
        expect(backgroundJobOf(conversations, "conv-overrun", id)).toMatchObject({ dir, label: "Lint" });
        expect(note).toContain(`The \`wait\` tool (target "${id}")`);
        expect(note).toContain(`the \`stop\` tool (target "${id}")`);
        expect(note).toContain(`${dir}/out`);
        expect(note).not.toContain("by itself");
        expect(settledBackgroundJobs(conversations, "conv-overrun").running.map((job) => job.id)).toEqual([id]);
    });

    test("still running, then finished before its turn ended, wakes nobody", async () => {
        const { dir } = await overrun(jobsOf("conv-overrun-done"), "");
        writeFileSync(join(dir, "status"), "0\n");
        expect(settledBackgroundJobs(conversations, "conv-overrun-done")).toEqual({ running: [], unseen: [] });
    });

    test("still running in a turn that hears news starts the job's news and says it will come", async () => {
        const started: string[] = [];
        const { id, note } = await overrun({ ...jobsOf("conv-news"), news: (job) => void started.push(job.id) }, "");
        expect(started).toEqual([id]);
        expect(note).toContain("will be said into your turn by itself");
    });

    test("finished is told nothing, unless it ended at a one-time-password prompt a person could answer", async () => {
        const hooks = bashTmuxHooks({ jobs: withTerminalHandoff(jobsOf("conv-ended"), true, false, "oc_") });
        await handedBy(hooks, { command: "pnpm test" });
        expect(await told(hooks, "✓ rejects a wrong password\n12 pass\n")).toBe("");
        await handedBy(hooks, { command: "npm publish" });
        expect(await told(hooks, "npm error code EOTP\nnpm error This operation requires a one-time password from your authenticator.\n--- [exit 1, 2s]")).toContain(
            "`oc_terminal_request_help` hands that terminal to a person",
        );
    });

    // 2026-12-04: the hand-off to a person is said only on a call at a prompt, and only where the turn holds the tool.
    const PLAIN = "building…";
    const PASSWORD = "Enter passphrase for key '/root/.ssh/id_ed25519':\n";
    const BLOCKED = "\n--- waiting for input: sudo ls (pid 77)";
    test.each([
        ["running on", PLAIN, true, { wait: true, handoff: false }],
        ["ending at a password prompt", PASSWORD, true, { wait: true, handoff: true }],
        ["ending at a password prompt, without the tool", PASSWORD, false, { wait: true, handoff: false }],
        ["blocked reading its terminal", BLOCKED, true, { wait: false, handoff: true }],
        ["blocked reading its terminal, without the tool", BLOCKED, false, { wait: false, handoff: false }],
    ])("%s is told to wait only where waiting helps, and of the hand-off only where it holds", async (_name, printed, mounted, expected) => {
        const { note } = await overrun(withTerminalHandoff(jobsOf("conv-prompt"), mounted, true), printed);
        expect({ wait: note.includes("`wait` tool"), handoff: note.includes("mcp__terminal__request_help") }).toEqual(expected);
        expect(note).toContain("`stop` tool");
        // The tool waits behind ToolSearch in this turn, so the note says how to load it.
        expect(note.includes("select:mcp__terminal__request_help")).toBe(expected.handoff);
    });
});
