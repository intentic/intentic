import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { mergeHeavyRules, type HeavyCommandOverrides } from "@intentic/constants/heavy-rules";
import { agentSessionName } from "@intentic/sandbox-contract/session-names";
import { shellQuote } from "@intentic/sandbox-run/quote";
import { syncHookOutput } from "../run/harness/harness-hooks.testing.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { OOM_SCORE, priorityOf } from "../../workload/workload-class.js";
import type { SecretAccess } from "../../secrets/secret-access.js";
import { queueRunEnabled } from "../../workload/heavy-commands.js";
import { learnedSignatureOf } from "../../system/resources/queue/learned-lines.js";
import { turnProof } from "../../seams/workload-stamp.js";
import { bashTmuxHooks, NO_PROMPTS, softTimeoutOf, withTerminalHandoff } from "./agent-terminals.js";
import { PIPESTATUS_TRAP } from "./pane/command-file.js";
import { backgroundJobOf, type BackgroundJob, noteJobShell, settledBackgroundJobs } from "./jobs/background-jobs.js";

// One fleet's actors, and the cards a turn here parks in them.
const actors = memoryFleet().conversations;

// The command's own file, as the pane runs it: behind the trap that records its last pipeline's statuses.
const script = (command: string): string => `${PIPESTATUS_TRAP}${command}\n`;

// Demotes a command via nice/ionice and ranks it for the OOM killer, turns off the prompts that wait in a pane for good,
// then `bash` runs its file with nothing on stdin, before tmux-run sees it.
const demoted = (file: string, heavyEnv = ""): string =>
    `nice -n 19 ionice -c 2 -n 7 choom -n ${String(OOM_SCORE.command)} -- ${NO_PROMPTS}${heavyEnv}bash ${shellQuote(file)} </dev/null`;

// Carries the conversation id; every forked process inherits it, marking the run as agent-started, not the sandbox's
// own.
const born = (inner: string): string => `INTENTIC_AGENT_SESSION=${shellQuote("3f2a9b1c-0000-0000-0000-000000000000")} ${inner}`;

const hookOf = (hooks: ReturnType<typeof bashTmuxHooks>) => {
    const hook = hooks.PreToolUse?.[0]?.hooks[0];
    if (hook === undefined) {
        throw new Error("PreToolUse hook not registered");
    }
    return hook;
};

const preToolUse = (toolInput: unknown, hooks = bashTmuxHooks(), agentId?: string) =>
    hookOf(hooks)(
        {
            hook_event_name: "PreToolUse",
            tool_name: "Bash",
            tool_input: toolInput,
            tool_use_id: "tu-1",
            session_id: "3f2a9b1c-0000-0000-0000-000000000000",
            transcript_path: "/tmp/t",
            cwd: WORKSPACE_ROOT,
            ...(agentId === undefined ? {} : { agent_id: agentId }),
        },
        "tu-1",
        { signal: new AbortController().signal },
    );

const rewritten = async (toolInput: unknown, hooks?: ReturnType<typeof bashTmuxHooks>, agentId?: string): Promise<string | undefined> => {
    const specific = syncHookOutput(await preToolUse(toolInput, hooks, agentId)).hookSpecificOutput;
    const updated = specific?.hookEventName === "PreToolUse" ? specific.updatedInput : undefined;
    return updated?.["command"] as string | undefined;
};

// What the hook handed tmux-run: the command it rewrote the call to, and the files beside `line` it named with `-f`.
interface Handover {
    readonly command: string;
    readonly dir: string;
    readonly line: string;
    readonly agent: string;
    readonly said: string;
    readonly name: string;
}

const handover = async (toolInput: unknown, hooks?: ReturnType<typeof bashTmuxHooks>): Promise<Handover> => {
    const command = (await rewritten(toolInput, hooks)) ?? "";
    const file = / -f (\S+) /u.exec(command)?.[1] ?? "";
    const dir = dirname(file.replaceAll("'", ""));
    const read = (name: string): string => readFileSync(join(dir, name), "utf8");
    const files = { command, dir, line: read("line"), agent: read("agent"), said: read("said"), name: read("name") };
    rmSync(dir, { recursive: true, force: true });
    return files;
};

// The whole rewritten call: tmux-run, the env flags, then the one file every other fact about the command is in.
const call = (dir: string, envFlags = ""): string => `/usr/local/bin/tmux-run ${envFlags}-f ${shellQuote(join(dir, "line"))} agent-3f2a9b1c`;

test("wraps the command in tmux-run under the session's agent-* tmux session, demoted, handed over by file", async () => {
    const files = await handover({ command: "echo hi", description: "Say Hi!" });
    expect(files).toEqual({
        command: call(files.dir),
        dir: files.dir,
        line: `${born(demoted(join(files.dir, "agent")))}\n`,
        agent: script("echo hi"),
        said: "echo hi",
        name: "say-hi",
    });
    expect(files.dir).toStartWith(join(tmpdir(), "intentic-run-"));
});

// #72: an in-process subagent shares its parent's session id, so the output filter's repeat cache is told which agent ran
// the command; the main thread's call names none.
test("names the in-process subagent that made the call beside the line, and none for the main thread", async () => {
    const callerOf = async (agentId?: string): Promise<string | undefined> => {
        const command = (await rewritten({ command: "echo hi" }, undefined, agentId)) ?? "";
        const dir = dirname((/ -f (\S+) /u.exec(command)?.[1] ?? "").replaceAll("'", ""));
        const caller = join(dir, "caller");
        const said = existsSync(caller) ? readFileSync(caller, "utf8") : undefined;
        rmSync(dir, { recursive: true, force: true });
        return said;
    };
    expect(await callerOf("a8afce09da420285a")).toBe("a8afce09da420285a");
    expect(await callerOf()).toBeUndefined();
});

test("single-quotes in the command survive the handover, which quotes nothing", async () => {
    const files = await handover({ command: "echo 'a b'" });
    expect([files.agent, files.said, files.name]).toEqual([script("echo 'a b'"), "echo 'a b'", "run"]);
});

test("keeps the tool input's other fields", async () => {
    const specific = syncHookOutput(await preToolUse({ command: "sleep 1", run_in_background: true, timeout: 5000 })).hookSpecificOutput;
    const updated = specific?.hookEventName === "PreToolUse" ? specific.updatedInput : undefined;
    expect(updated?.["run_in_background"]).toBe(true);
    expect(updated?.["timeout"]).toBe(5000);
});

test("leaves non-string commands and already-wrapped commands alone", async () => {
    expect(await preToolUse({ command: 42 })).toEqual({});
    expect(await preToolUse({ command: "/usr/local/bin/tmux-run agent-x 'ls' run" })).toEqual({});
    expect(await preToolUse({ command: "/usr/local/bin/tmux-run -e FOO agent-x 'ls' run" }, bashTmuxHooks(["FOO"]))).toEqual({});
});

test("stamps the pane command with the conversation owner, and refuses one outside the safe charset", async () => {
    // INTENTIC_TURN_OWNER stamps the pane so its whole process tree is attributable to the conversation, and
    // INTENTIC_TURN_PROOF is the daemon's signature on that stamp, so a process cannot claim another conversation.
    const owned = await handover({ command: "echo hi" }, bashTmuxHooks([], undefined, "conv-1"));
    expect(owned.line).toBe(
        `INTENTIC_AGENT_SESSION=${shellQuote("3f2a9b1c-0000-0000-0000-000000000000")} INTENTIC_TURN_OWNER=conv-1 INTENTIC_TURN_PROOF=${turnProof("conv-1")} ${demoted(join(owned.dir, "agent"))}\n`,
    );
    // Unquoted in the shell line, so an id with unsafe characters is dropped rather than substituted.
    const unsafe = await handover({ command: "echo hi" }, bashTmuxHooks([], undefined, "conv;rm -rf /"));
    expect(unsafe.line).toBe(`${born(demoted(join(unsafe.dir, "agent")))}\n`);
});

// A background job is the one command whose pane must outlive the turn's CLI, so it carries `-b <dir>`: that flag is
// what stops tmux-run killing the pane when the turn's exit SIGTERMs the wrapper, and the dir is where the daemon
// reads the completion nobody is left to see. The command's files go in that same dir.
test("a background command carries a job dir, holds its files, and is filed for the turn's ending to adopt", async () => {
    const jobs = { conversationId: "conv-bg", profile: {}, conversations: actors };
    const command = await rewritten(
        { command: "pnpm build", description: "Build the app", run_in_background: true },
        bashTmuxHooks([], undefined, undefined, undefined, undefined, undefined, jobs),
    );
    const dir = /tmux-run -b (\S+) -f /.exec(command ?? "")?.[1] ?? "";
    expect(dir).toStartWith(join(tmpdir(), "intentic-run-job-"));
    expect(command).toBe(`/usr/local/bin/tmux-run -b ${shellQuote(dir)} -f ${shellQuote(join(dir, "line"))} agent-3f2a9b1c`);
    expect(readFileSync(join(dir, "agent"), "utf8")).toBe(script("pnpm build"));
    noteJobShell(actors, "tu-1", "bsh42");
    expect(backgroundJobOf(actors, "conv-bg", "bsh42")?.dir).toBe(dir);
    // What tmux-run writes first (the handover's own file is `line`, so its presence says nothing about a start);
    // without it the settle would read the job as one that never ran.
    writeFileSync(join(dir, "cmd"), "pnpm build\n");
    // The registry holds the same job, so the settle that follows can hand it to a watch.
    const filed = settledBackgroundJobs(actors, "conv-bg").running;
    expect(filed.map((job: BackgroundJob) => job.dir)).toEqual([dir]);
    expect(filed[0]?.command).toBe("pnpm build");
    // What the chat shows the job as: the agent's own words for the call, not its command.
    expect(filed[0]?.label).toBe("Build the app");
    rmSync(dir, { recursive: true, force: true });
});

test("an ordinary command, and a background one with nowhere to deliver a wake, carry no job dir", async () => {
    const jobs = { conversationId: "conv-bg-none", profile: {}, conversations: actors };
    // Foreground: dies with the turn as everything else does, which is what its timeout semantics need.
    expect((await handover({ command: "pnpm build" }, bashTmuxHooks([], undefined, undefined, undefined, undefined, undefined, jobs))).command).not.toContain(
        "-b ",
    );
    // No conversation: a job that outlived the turn would have nobody to report to.
    expect((await handover({ command: "pnpm build", run_in_background: true })).command).not.toContain("-b ");
    expect(settledBackgroundJobs(actors, "conv-bg-none")).toEqual({ running: [], unseen: [] });
});

test("forwards env key NAMES as sorted -e flags before the file: never values", async () => {
    const files = await handover({ command: "echo hi", description: "Say Hi!" }, bashTmuxHooks(["IMAP_PASSWORD_IMAP", "DISCORD_BOT_TOKEN_DISCORD"]));
    expect(files.command).toBe(call(files.dir, "-e DISCORD_BOT_TOKEN_DISCORD -e IMAP_PASSWORD_IMAP "));
});

test("drops env keys that are not plain identifiers: they land unquoted in every rewritten command", async () => {
    const files = await handover({ command: "echo hi" }, bashTmuxHooks(["PATH", "bad key", "1BAD", "A=B"]));
    expect(files.command).toBe(call(files.dir, "-e PATH "));
});

test("agentSessionName derives the same agent-* name the hook routes commands through", () => {
    expect(agentSessionName("3f2a9b1c-0000-0000-0000-000000000000")).toBe("agent-3f2a9b1c");
    // Empty after sanitizing the charset ⇒ no valid session name.
    expect(agentSessionName("!@#$")).toBeUndefined();
    expect(agentSessionName("")).toBeUndefined();
});

test("an isolated turn's Bash joins the turn's namespace, inside the tmux wrapper", async () => {
    const plan = {
        worktree: `${HISTORY_ROOT}/worktrees/abc`,
        root: WORKSPACE_ROOT,
        mirrors: [],
        overlays: `${HISTORY_ROOT}/overlays/abc`,
        fence: undefined,
    };
    const anchor = { pid: 4321, cwd: WORKSPACE_ROOT, plan, dispose: () => {} };
    const files = await handover({ command: "sed -i s/a/b/ x.ts", description: "edit" }, bashTmuxHooks([], { plan, anchor }));
    // tmux-run stays outside the namespace; only the line the pane runs crosses in, already demoted.
    expect(files.line).toBe(
        // Unsets PWD/OLDPWD, whose daemon-side values would resolve relative paths outside the mirrors.
        `${born(`nsenter --mount=/proc/4321/ns/mnt --wdns=${shellQuote("/work")} -- env -u PWD -u OLDPWD ${demoted(join(files.dir, "agent"))}`)}\n`,
    );
    expect(files.agent).toBe(script("sed -i s/a/b/ x.ts"));
});

// `said` is the agent's own command, not the wrapped line the pane actually runs: the output filter matches cleaners
// against and records that string.
test("the filter's words are the agent's own command, never the wrapper the pane runs", async () => {
    const plan = { worktree: "/wt", root: WORKSPACE_ROOT, mirrors: [], overlays: `${HISTORY_ROOT}/overlays/abc`, fence: undefined };
    const anchor = { pid: 4321, cwd: WORKSPACE_ROOT, plan, dispose: () => {} };
    const files = await handover({ command: "grep -rn needle src", description: "search" }, bashTmuxHooks([], { plan, anchor }));
    expect(files.said).toBe("grep -rn needle src");
    // The wrapper is still what runs: it just no longer stands in for the command in the ledger.
    expect(files.line).toContain("nsenter --mount=/proc/4321/ns/mnt");
});

// Unanchored isolation rewrites paths into the worktree; the words follow, since the redirected line is what ran.
test("the filter's words are the redirected command when an isolated turn has no namespace to join", async () => {
    const plan = {
        worktree: `${HISTORY_ROOT}/worktrees/abc`,
        root: WORKSPACE_ROOT,
        mirrors: [],
        overlays: `${HISTORY_ROOT}/overlays/abc`,
        fence: undefined,
    };
    const files = await handover({ command: "wc -l /work/intentic/x.ts" }, bashTmuxHooks([], { plan }));
    expect(files.said).toBe("wc -l /history/worktrees/abc/intentic/x.ts");
});

// No-namespace fallback: without CAP_SYS_ADMIN the mounts cannot be built, so paths are substituted directly instead of
// via nsenter.
test("without an anchor, an isolated turn's Bash has its main-tree paths rewritten into the worktree", async () => {
    const plan = {
        worktree: `${HISTORY_ROOT}/worktrees/abc`,
        root: WORKSPACE_ROOT,
        mirrors: ["intentic/node_modules"],
        overlays: `${HISTORY_ROOT}/overlays/abc`,
        fence: undefined,
    };
    const files = await handover({ command: "sed -i s/a/b/ /work/intentic/x.ts" }, bashTmuxHooks([], { plan }));
    expect(files.agent).toBe(script("sed -i s/a/b/ /history/worktrees/abc/intentic/x.ts"));
    // No namespace to join, so nothing wraps the command: only its paths moved.
    expect(files.line).not.toContain("nsenter");
});

test("the Bash rewrite leaves the shared subtrees and any path that merely starts with the root alone", async () => {
    const plan = {
        worktree: "/wt",
        root: WORKSPACE_ROOT,
        mirrors: ["intentic/node_modules"],
        overlays: `${HISTORY_ROOT}/overlays/abc`,
        fence: undefined,
    };
    const rewrite = async (command: string): Promise<string> => (await handover({ command }, bashTmuxHooks([], { plan }))).agent;
    // Dependency trees and the untracked state dir resolve to the main checkout, not the worktree.
    expect(await rewrite("/work/intentic/node_modules/.bin/tsgo")).toContain("/work/intentic/node_modules/.bin/tsgo");
    expect(await rewrite("cat /work/.intentic/records/sessions/claude/projects/x.jsonl")).toContain(
        "/work/.intentic/records/sessions/claude/projects/x.jsonl",
    );
    // `.intentic/config` is tracked and moves with the root, unlike the untracked paths above.
    expect(await rewrite("cat /work/.intentic/config/settings.json")).toContain("/wt/.intentic/config/settings.json");
    // `/mnt/intentic-main` is a deliberate main-tree door; `./workspace` only looks like the root.
    expect(await rewrite("diff /mnt/intentic-main/x /work/x")).toContain("/mnt/intentic-main/x /wt/x");
    expect(await rewrite("ls ./workspace")).toContain("./workspace");
});

// The badge marks every command, not just risky ones: anything forked from here, however many levels down, must be able
// to tell it started inside a conversation.
test("every command is born carrying the conversation that ran it, ahead of the namespace hop", async () => {
    expect((await handover({ command: "echo hi" })).line).toContain(born("nice"));

    // An env assignment is a shell construct: placed after nsenter it would be exec'd as a program name.
    const plan = { worktree: "/wt", root: WORKSPACE_ROOT, mirrors: [], overlays: "/ov", fence: undefined };
    const anchored = await handover(
        { command: "pnpm exec tsx src/main.ts" },
        bashTmuxHooks([], { plan, anchor: { pid: 4242, cwd: WORKSPACE_ROOT, plan, dispose: () => {} } }),
    );
    expect(anchored.line).toContain(born("nsenter"));
});

// THE HEAVY TABLE RIDES DOWN; NOTHING IS DECIDED FROM THE LINE. Whether a program queues is judged as it starts
// (@intentic/constants heavy-hook.cjs, heavy-exec.cjs): here the hook only hands every program of the line the table,
// inside the namespace hop and the demotion, so what it starts is judged in the tree it runs in.

const heavy = (overrides: HeavyCommandOverrides = {}) => {
    const config = mergeHeavyRules(overrides);
    return () => Promise.resolve(config);
};

// The JSON table a line carries, read back out of its INTENTIC_HEAVY assignment.
const tableOf = (line: string): Record<string, unknown> => {
    const quoted = /INTENTIC_HEAVY=('(?:[^']|'\\'')*')/u.exec(line)?.[1] ?? "''";
    return JSON.parse(quoted.slice(1, -1).replaceAll(`'\\''`, "'")) as Record<string, unknown>;
};

test("every line carries the heavy table, between the demotion and the shell it runs in", async () => {
    const files = await handover({ command: "git status" }, bashTmuxHooks([], undefined, undefined, undefined, heavy()));
    // Whatever the words: `git status` gets the same table as `pnpm test`, because the words decide nothing.
    const at = files.line.indexOf("env INTENTIC_HEAVY=");
    expect(at).toBeGreaterThan(files.line.indexOf("choom"));
    expect(at).toBeLessThan(files.line.indexOf(`bash ${shellQuote(join(files.dir, "agent"))}`));
    expect(files.line).toContain(`NODE_OPTIONS="--require `);
    expect(tableOf(files.line)).toEqual({
        rules: mergeHeavyRules(),
        queue: queueRunEnabled(),
        ...(queueRunEnabled() ? { queueRun: "/usr/local/bin/queue-run" } : {}),
        offloadRun: "/usr/local/bin/offload-run",
        offload: {},
        klass: priorityOf({ class: "toolchain" }),
    });
});

// Switching the queue off must not also drop what a build is to the OOM killer: the class still rides down.
test("a table with the queue switched off still ranks heavy programs", async () => {
    const files = await handover({ command: "pnpm test" }, bashTmuxHooks([], undefined, undefined, undefined, heavy({ queue: false })));
    expect(tableOf(files.line)).toMatchObject({ queue: false, klass: { oomScoreAdj: OOM_SCORE.heavy, nice: 19, lowIo: true } });
});

test("the owner's own rule and hold ceiling reach the programs as the merged table", async () => {
    const files = await handover(
        { command: "make all" },
        bashTmuxHooks([], undefined, undefined, undefined, heavy({ ruleEdits: [{ id: "slow-make", pattern: "^make\\b", maxHoldSeconds: 7200 }] })),
    );
    expect((tableOf(files.line)["rules"] as { rules: unknown[] }).rules[0]).toEqual({ id: "slow-make", pattern: "^make\\b", maxHoldSeconds: 7200 });
});

// (2026-11-25, the shinobi-society audit) A LINE THAT GREW HEAVY OUTSIDE THE QUEUE QUEUES ITS NEXT RUN: its signature goes
// beside it, where the daemon measures it by, and once it was learned heavy the line runs behind queue-run, inside the
// table and ahead of the shell that runs it. Unlearned, or with peaks that cannot be read, it runs as before.
describe("a learned heavy line", () => {
    const LINE = "python3 tools/gen.py --all 2>&1 | tail -40";
    const GIB = 1024 ** 3;
    // As the hook names it from where the call ran (queue/learned-lines.ts, whose own tests say how).
    const KEY = learnedSignatureOf(LINE, WORKSPACE_ROOT)?.key ?? "";
    const learned = (peakBytes: number | undefined, fail = false) => ({
        learned: async (key: string) => {
            if (fail) {
                throw new Error("unreadable");
            }
            return key === KEY && peakBytes !== undefined ? { command: "python3 tools/gen.py --all", peakBytes, runs: 1 } : undefined;
        },
    });
    // The rewritten line and the signature written beside it, before the run dir goes.
    const run = async (peaks: ReturnType<typeof learned>) => {
        const hooks = bashTmuxHooks([], undefined, undefined, undefined, heavy(), undefined, undefined, peaks);
        const command = (await rewritten({ command: LINE }, hooks)) ?? "";
        const dir = dirname((/ -f (\S+) /u.exec(command)?.[1] ?? "").replaceAll("'", ""));
        const read = (name: string): string | undefined => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : undefined);
        const files = { dir, line: read("line") ?? "", signature: read("signature") };
        rmSync(dir, { recursive: true, force: true });
        return files;
    };
    test("runs behind queue-run at its learned price once it peaked at a gibibyte or more", async () => {
        expect(KEY).toEndWith(": python3 tools/gen.py --all");
        const files = await run(learned(3.5 * GIB));
        expect(JSON.parse(files.signature ?? "{}")).toEqual({ key: KEY, command: "python3 tools/gen.py --all" });
        const queued = files.line.indexOf("/usr/local/bin/queue-run --pool learned --limit 2 ");
        if (!queueRunEnabled()) {
            expect(queued).toBe(-1);
            return;
        }
        expect(queued).toBeGreaterThan(files.line.indexOf("env INTENTIC_HEAVY="));
        expect(queued).toBeLessThan(files.line.indexOf(`bash ${shellQuote(join(files.dir, "agent"))}`));
        expect(files.line).toContain(`--size 3584m --key ${shellQuote(KEY)} `);
    });

    test("runs as before when never learned, learned light, or its peaks cannot be read", async () => {
        for (const peaks of [learned(undefined), learned(0.5 * GIB), learned(4 * GIB, true)]) {
            const files = await run(peaks);
            expect(files.line).toContain("env INTENTIC_HEAVY=");
            expect(files.line).not.toContain("queue-run --pool learned");
        }
    });
});

test("a sandbox with no table configured runs the line with no table at all", async () => {
    expect((await handover({ command: "pnpm test" })).line).not.toContain("INTENTIC_HEAVY");
});

test("the table rides inside the namespace hop, so a slot is held in the tree the command runs in", async () => {
    const plan = { worktree: "/wt", root: WORKSPACE_ROOT, mirrors: [], overlays: "/ov", fence: undefined };
    const files = await handover(
        { command: "pnpm test" },
        bashTmuxHooks([], { plan, anchor: { pid: 4242, cwd: WORKSPACE_ROOT, plan, dispose: () => {} } }, undefined, undefined, heavy()),
    );
    expect(files.line.indexOf("nsenter")).toBeLessThan(files.line.indexOf("INTENTIC_HEAVY"));
});

// The kinds the owner sends to a runner (settings `offload.commands`) travel with the table; a program of such a kind
// goes there as it starts (heavy-turn.cjs), keeping the queue for running it here when the runner cannot take it.
const offloadTo = (map: Record<string, string>) => () => Promise.resolve(map);

test("the kinds sent to a runner travel with the table", async () => {
    const files = await handover({ command: "pnpm test" }, bashTmuxHooks([], undefined, undefined, undefined, heavy(), offloadTo({ "package-script": "runner-omen" })));
    expect(tableOf(files.line)).toMatchObject({ offloadRun: "/usr/local/bin/offload-run", offload: { "package-script": "runner-omen" } });
});

test("a line that resolved a secret sends nothing to a runner, whatever its kind", async () => {
    const bundle: SecretAccess = {
        list: async () => [{ name: "TOKEN", value: "t0k3n", source: "sandbox" }],
        used: () => {},
        release: async () => ({ ok: true }),
    };
    const reference = `{{secret:${"TOKEN"}}}`;
    const files = await handover(
        { command: `TOKEN=${reference} pnpm test` },
        bashTmuxHooks([], undefined, undefined, bundle, heavy(), offloadTo({ "package-script": "runner-omen" })),
    );
    expect(tableOf(files.line)).toMatchObject({ offload: {} });
    // The pane runs the resolved line from its own 0600 file, which removes itself; the filter is told the reference form.
    const removed = `rm -f -- ${shellQuote(join(files.dir, "agent"))}; `;
    expect([files.agent, files.said]).toEqual([`${removed}${script("TOKEN=t0k3n pnpm test")}`, `TOKEN=${reference} pnpm test`]);
});

test("a table that cannot be read costs the command nothing", async () => {
    const files = await handover({ command: "pnpm test" }, bashTmuxHooks([], undefined, undefined, undefined, () => Promise.reject(new Error("nope"))));
    expect(files.line).toBe(`${born(demoted(join(files.dir, "agent")))}\n`);
});

test("a pool or label out of the config file is data in the table, never shell", async () => {
    // Config values are agent-writable and reach a shell line; single-quoted JSON is data only.
    const label = "x'; touch /tmp/pwned; '";
    const files = await handover(
        { command: "make all" },
        bashTmuxHooks([], undefined, undefined, undefined, heavy({ ruleEdits: [{ id: label, pattern: "\\bmake\\b", pool: "$(id)" }] })),
    );
    expect((tableOf(files.line)["rules"] as { rules: { id: string; pattern: string; pool?: string }[] }).rules[0]).toEqual({ id: label, pattern: "\\bmake\\b", pool: "$(id)" });
});

// `pkill -f vite` matched its own call's command line and killed it: 161 results with no output and exit 144. With the
// command handed over by file, no argv carries it — nor the window name, nor the words the filter reads.
test("a pkill pattern the command names appears in no argv of its own call, and runs as written", async () => {
    const files = await handover({ command: "pkill -f vite; rm -rf node_modules/.vite && pnpm dev", description: "Kill vite" });
    expect(files.command).not.toContain("vite");
    expect(files.agent).toBe(script("pkill -f vite; rm -rf node_modules/.vite && pnpm dev"));
    expect(files.name).toBe("kill-vite");
    expect(files.line).not.toContain("vite");
});

// A call that asked for longer than the CLI's two-minute default used to come back at 110 s anyway (922 times in one
// week), and its agent then polled the log. Since the default came down to 20 s (2026-12-03), a shorter timeout is waited
// on past its end, so the CLI's own kill still lands when asked instead of an early return handing the command on.
test("tmux-run waits as long as the call asked for, less a margin, and never past ten minutes", () => {
    expect(softTimeoutOf(undefined)).toBeUndefined();
    expect([1_000, 30_000, 115_000, 120_000].map((ms) => softTimeoutOf(ms))).toEqual([20, 40, 125, 110]);
    expect([121_000, 300_000, 600_000, 3_600_000].map((ms) => softTimeoutOf(ms))).toEqual([111, 290, 590, 590]);
});

// With no progress news to follow an early return (a runtime that takes no words mid-turn, a turn that files no job), the
// agent would only poll the log, so such a call keeps the 110 s it had before the news.
test("without progress news a call keeps the 110 s floor it had before", () => {
    expect(softTimeoutOf(undefined, false)).toBe(110);
    expect([1_000, 60_000, 120_000].map((ms) => softTimeoutOf(ms, false))).toEqual([110, 110, 110]);
    expect([300_000, 600_000].map((ms) => softTimeoutOf(ms, false))).toEqual([290, 590]);
});

test("a long call's wait rides beside its line as `soft`; an ordinary call in a turn that hears news writes none", async () => {
    const dirOf = (command: string | undefined): string => dirname((/ -f (\S+) /u.exec(command ?? "")?.[1] ?? "").replaceAll("'", ""));
    const heard = bashTmuxHooks([], undefined, undefined, undefined, undefined, undefined, { conversationId: "conv-soft-news", profile: {}, conversations: actors, news: () => undefined });
    const long = dirOf(await rewritten({ command: "pnpm test", timeout: 300_000 }, heard));
    expect(readFileSync(join(long, "soft"), "utf8")).toBe("290\n");
    rmSync(long, { recursive: true, force: true });
    const plain = dirOf(await rewritten({ command: "pnpm test" }, heard));
    expect(existsSync(join(plain, "soft"))).toBe(false);
    rmSync(plain, { recursive: true, force: true });
    // No news to follow an early return: the call keeps the 110 s it had before.
    const quiet = dirOf(await rewritten({ command: "pnpm test" }));
    expect(readFileSync(join(quiet, "soft"), "utf8")).toBe("110\n");
    rmSync(quiet, { recursive: true, force: true });
});

const postToolUse = (hooks: ReturnType<typeof bashTmuxHooks>, response: unknown) => {
    const hook = hooks.PostToolUse?.find((matcher) => matcher.matcher === "Bash")?.hooks[0];
    if (hook === undefined) {
        throw new Error("PostToolUse Bash hook not registered");
    }
    return hook(
        {
            hook_event_name: "PostToolUse",
            tool_name: "Bash",
            tool_input: {},
            tool_response: response,
            tool_use_id: "tu-1",
            session_id: "3f2a9b1c-0000-0000-0000-000000000000",
            transcript_path: "/tmp/t",
            cwd: WORKSPACE_ROOT,
        },
        "tu-1",
        { signal: new AbortController().signal },
    );
};

test("a foreground call that came back still running is filed as a job the agent waits on, not a log it polls", async () => {
    const jobs = { conversationId: "conv-overrun", profile: {}, conversations: actors };
    const hooks = bashTmuxHooks([], undefined, undefined, undefined, undefined, undefined, jobs);
    const command = await rewritten({ command: "pnpm test", description: "Run the tests" }, hooks);
    const dir = dirname((/ -f (\S+) /u.exec(command ?? "")?.[1] ?? "").replaceAll("'", ""));
    // What tmux-run leaves for a command still running: its own files, and no status yet.
    writeFileSync(join(dir, "cmd"), "pnpm test\n");
    writeFileSync(join(dir, "out"), "12 pass\n");
    const output = syncHookOutput(await postToolUse(hooks, { stdout: `12 pass\n\n--- command still running in tmux window run-the-tests · output so far: ${dir}/out`, stderr: "" }));
    const specific = output.hookSpecificOutput;
    const told = specific?.hookEventName === "PostToolUse" ? (specific.additionalContext ?? "") : "";
    const id = /background job (\S+)\./u.exec(told)?.[1] ?? "";
    const job = backgroundJobOf(actors, "conv-overrun", id);
    expect(job?.dir).toBe(dir);
    expect(job?.label).toBe("Run the tests");
    expect(told).toContain(`target "${id}"`);
    // Still running as the turn ends: awaited, so its exit wakes the conversation.
    expect(settledBackgroundJobs(actors, "conv-overrun").running.map((filed) => filed.id)).toEqual([id]);
    rmSync(dir, { recursive: true, force: true });
});

test("a foreground call that finished, or came back early and then finished in its turn, wakes nobody", async () => {
    const jobs = { conversationId: "conv-overrun-done", profile: {}, conversations: actors };
    const hooks = bashTmuxHooks([], undefined, undefined, undefined, undefined, undefined, jobs);
    await rewritten({ command: "ls" }, hooks);
    expect(await postToolUse(hooks, { stdout: "a\nb\n", stderr: "" })).toEqual({});
    const command = await rewritten({ command: "pnpm test" }, hooks);
    const dir = dirname((/ -f (\S+) /u.exec(command ?? "")?.[1] ?? "").replaceAll("'", ""));
    writeFileSync(join(dir, "cmd"), "pnpm test\n");
    await postToolUse(hooks, { stdout: "--- command still running in tmux window run · output so far: x", stderr: "" });
    writeFileSync(join(dir, "status"), "0\n");
    // The agent was handed the result to look at in its turn; a finished overrun is not an unread completion.
    expect(settledBackgroundJobs(actors, "conv-overrun-done")).toEqual({ running: [], unseen: [] });
    rmSync(dir, { recursive: true, force: true });
});

// A filed overrun's job, as the PostToolUse hook leaves it: the id the agent was told, and its capture dir.
const overrun = async (hooks: ReturnType<typeof bashTmuxHooks>, conversationId: string, stdout: (dir: string) => string): Promise<{ id: string; dir: string; told: string }> => {
    const command = await rewritten({ command: "npx eslint src/a.vue 2>&1 | tail -10" }, hooks);
    const dir = dirname((/ -f (\S+) /u.exec(command ?? "")?.[1] ?? "").replaceAll("'", ""));
    writeFileSync(join(dir, "cmd"), "npx eslint src/a.vue 2>&1 | tail -10\n");
    writeFileSync(join(dir, "out"), "");
    const specific = syncHookOutput(await postToolUse(hooks, { stdout: stdout(dir), stderr: "" })).hookSpecificOutput;
    const told = specific?.hookEventName === "PostToolUse" ? (specific.additionalContext ?? "") : "";
    const id = /background job (\S+?)[.:]/u.exec(told)?.[1] ?? "";
    expect(backgroundJobOf(actors, conversationId, id)?.dir).toBe(dir);
    return { id, dir, told };
};

test("a call that came back at a prompt is told how to end it and run it so it cannot ask, never to wait on it", async () => {
    const jobs = withTerminalHandoff({ conversationId: "conv-at-prompt", profile: {}, conversations: actors }, true, true);
    const hooks = bashTmuxHooks([], undefined, undefined, undefined, undefined, undefined, jobs);
    const { id, dir, told } = await overrun(
        hooks,
        "conv-at-prompt",
        (at) => `\n--- waiting for input: npm exec eslint src/a.vue (pid 4242)\n--- command still running in tmux window run · output so far: ${at}/out`,
    );
    expect(told).toContain("That command is waiting for input: npm exec eslint src/a.vue (pid 4242) is blocked reading its terminal");
    expect(told).toContain(`The \`stop\` tool (target "${id}") ends it`);
    // The hand-off by the name the tool list shows, with how to load it where it waits behind ToolSearch.
    expect(told).toContain("`mcp__terminal__request_help` (load it first with ToolSearch `select:mcp__terminal__request_help`) hands its terminal, still running, to a person");
    expect(told).not.toContain("`wait` tool");
    rmSync(dir, { recursive: true, force: true });
});

// 2026-12-04: the terminal hand-off left the system prompt for the shell's own answer, said only on a call at a prompt
// and only where the turn holds the tool (terminal-handoff.ts).
test("an overrun whose output ends at a password prompt names the hand-off; a plain overrun, or a turn without the tool, does not", async () => {
    const handed = bashTmuxHooks([], undefined, undefined, undefined, undefined, undefined, withTerminalHandoff({ conversationId: "conv-handoff", profile: {}, conversations: actors }, true, false));
    const prompted = await overrun(handed, "conv-handoff", (at) => `Enter passphrase for key '/root/.ssh/id_ed25519':\n\n--- command still running in tmux window run · output so far: ${at}/out`);
    expect(prompted.told).toContain("Its output ends at what looks like a prompt.");
    expect(prompted.told).toContain("`mcp__terminal__request_help` hands its terminal, still running, to a person");
    expect(prompted.told).not.toContain("ToolSearch");
    rmSync(prompted.dir, { recursive: true, force: true });
    const plain = await overrun(handed, "conv-handoff", (at) => `building…\n\n--- command still running in tmux window run · output so far: ${at}/out`);
    expect(plain.told).not.toContain("request_help");
    rmSync(plain.dir, { recursive: true, force: true });
    const without = bashTmuxHooks([], undefined, undefined, undefined, undefined, undefined, withTerminalHandoff({ conversationId: "conv-no-handoff", profile: {}, conversations: actors }, false, true));
    for (const stdout of [
        (at: string) => `Password:\n\n--- command still running in tmux window run · output so far: ${at}/out`,
        (at: string) => `\n--- waiting for input: sudo ls (pid 77)\n--- command still running in tmux window run · output so far: ${at}/out`,
    ]) {
        const unheld = await overrun(without, "conv-no-handoff", stdout);
        expect(unheld.told).not.toContain("request_help");
        rmSync(unheld.dir, { recursive: true, force: true });
    }
});

test("a call that ended at once at a one-time-password prompt is told to run it with </dev/tty and hand it over; any other is told nothing", async () => {
    const jobs = withTerminalHandoff({ conversationId: "conv-ended-otp", profile: {}, conversations: actors }, true, false, "oc_");
    const hooks = bashTmuxHooks([], undefined, undefined, undefined, undefined, undefined, jobs);
    await rewritten({ command: "npm publish" }, hooks);
    const specific = syncHookOutput(
        await postToolUse(hooks, { stdout: "npm error code EOTP\nnpm error This operation requires a one-time password from your authenticator.\n--- [exit 1, 2s]", stderr: "" }),
    ).hookSpecificOutput;
    const told = specific?.hookEventName === "PostToolUse" ? (specific.additionalContext ?? "") : "";
    expect(told).toContain("Run with `</dev/tty`, it waits at the prompt, and `oc_terminal_request_help` hands that terminal to a person");
    await rewritten({ command: "pnpm test" }, hooks);
    expect(await postToolUse(hooks, { stdout: "✓ rejects a wrong password\n12 pass\n", stderr: "" })).toEqual({});
});

// 2026-12-03: where the runtime takes words mid-turn, the job's progress is said into the turn by itself (job-news.ts), so
// the note says to carry on rather than to wait at once; a seed without news keeps the plain note.
test("an overrun filed by a turn that hears news starts the job's news and says it will come by itself", async () => {
    const started: string[] = [];
    const jobs = { conversationId: "conv-overrun-news", profile: {}, conversations: actors, news: (job: { readonly id: string }) => void started.push(job.id) };
    const hooks = bashTmuxHooks([], undefined, undefined, undefined, undefined, undefined, jobs);
    const { id, dir, told } = await overrun(hooks, "conv-overrun-news", (at) => `--- command still running in tmux window run · output so far: ${at}/out`);
    expect(started).toEqual([id]);
    expect(told).toContain("will be said into your turn by itself");
    expect(told).toContain(`The \`wait\` tool (target "${id}")`);
    rmSync(dir, { recursive: true, force: true });
    const quiet = bashTmuxHooks([], undefined, undefined, undefined, undefined, undefined, { conversationId: "conv-overrun-quiet", profile: {}, conversations: actors });
    const plain = await overrun(quiet, "conv-overrun-quiet", (at) => `--- command still running in tmux window run · output so far: ${at}/out`);
    expect(plain.told).not.toContain("by itself");
    rmSync(plain.dir, { recursive: true, force: true });
});

// 2026-10-04 and 170 times from 10-02 to 10-26: the agent was told to stop an overrun's job with TaskStop by the sandbox's
// id, and the CLI answered "No task found" from its validateInput, before any PreToolUse hook could step in. Every note
// about such a job now names the `stop` tool (subagent-wait.ts), and no PreToolUse hook pretends to catch TaskStop.
test("an overrun's note names the stop tool for its id, and TaskStop is only followed after the CLI's own stop", async () => {
    const jobs = { conversationId: "conv-stop-own-id", profile: {}, conversations: actors };
    const hooks = bashTmuxHooks([], undefined, undefined, undefined, undefined, undefined, jobs);
    const { id, dir, told } = await overrun(hooks, "conv-stop-own-id", (at) => `--- command still running in tmux window run · output so far: ${at}/out`);
    expect(told).toContain(`the \`stop\` tool (target "${id}")`);
    expect(told).toContain(`Full output so far: ${dir}/out`);
    expect(hooks.PreToolUse?.map((matcher) => matcher.matcher)).toEqual(["Bash"]);
    expect(hooks.PostToolUse?.map((matcher) => matcher.matcher)).toEqual(["TaskStop|KillShell|KillBash", "Bash"]);
    rmSync(dir, { recursive: true, force: true });
});

test("foreground calls leave room for queue waits under the SDK ceiling, preserving explicit short deadlines", async () => {
    for (const timeout of [undefined, 120_000, 300_000]) {
        const specific = syncHookOutput(await preToolUse({ command: "cargo build", timeout })).hookSpecificOutput;
        const updated = specific?.hookEventName === "PreToolUse" ? specific.updatedInput : undefined;
        expect(updated?.["timeout"]).toBe(600_000);
        const dir = dirname((/ -f (\S+) /u.exec(String(updated?.["command"]))?.[1] ?? "").replaceAll("'", ""));
        expect(readFileSync(join(dir, "wall"), "utf8")).toBe("590\n");
        rmSync(dir, { recursive: true, force: true });
    }
    const specific = syncHookOutput(await preToolUse({ command: "cargo build", timeout: 5000 })).hookSpecificOutput;
    const updated = specific?.hookEventName === "PreToolUse" ? specific.updatedInput : undefined;
    expect(updated?.["timeout"]).toBe(5000);
    const dir = dirname((/ -f (\S+) /u.exec(String(updated?.["command"]))?.[1] ?? "").replaceAll("'", ""));
    expect(existsSync(join(dir, "wall"))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
});

// A turn nobody reads along lets its CLI run a foreground call an hour (pinned-env.ts bashMaxTimeoutMs); the wall, the
// soft wait and the raised timeout follow that ceiling, not the CLI's default ten minutes.
test("a turn's own Bash ceiling sets the wall, the soft wait and the raised timeout below it", async () => {
    expect([600_000, 1_800_000, 3_600_000, 7_200_000].map((ms) => softTimeoutOf(ms, true, 3_600_000))).toEqual([590, 1790, 3590, 3590]);
    const hooks = bashTmuxHooks([], undefined, undefined, undefined, undefined, undefined, undefined, undefined, 3_600_000);
    const asked = async (timeout: number | undefined) => {
        const specific = syncHookOutput(await preToolUse({ command: "cargo build", timeout }, hooks)).hookSpecificOutput;
        const updated = specific?.hookEventName === "PreToolUse" ? specific.updatedInput : undefined;
        const dir = dirname((/ -f (\S+) /u.exec(String(updated?.["command"]))?.[1] ?? "").replaceAll("'", ""));
        const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : undefined);
        const seen = { timeout: updated?.["timeout"], wall: read("wall"), soft: read("soft") };
        rmSync(dir, { recursive: true, force: true });
        return seen;
    };
    expect(await asked(undefined)).toEqual({ timeout: 3_600_000, wall: "3590\n", soft: "110\n" });
    expect(await asked(1_800_000)).toEqual({ timeout: 3_600_000, wall: "3590\n", soft: "1790\n" });
    expect(await asked(5000)).toEqual({ timeout: 5000, wall: undefined, soft: "110\n" });
});
