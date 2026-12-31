import { spawn } from "node:child_process";
import * as fsOriginal from "node:fs";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sleep } from "@intentic/base/async";
import { parseProcStat } from "@intentic/base/proc-stat";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { unstubbed } from "@intentic/testing";
import { stubEnv, unstubAllEnvs, waitFor } from "@intentic/testing/bun";
import { z } from "zod";
import { type BackgroundJob, keepBackgroundJob, runningJobsOf } from "../../agent/tools/jobs/background-jobs.js";
import { openJobNow } from "../../agent/tools/jobs/background-jobs.testing.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { TMUX_RUN_BIN } from "../../terminal/terminal-run.js";
import { createCodexAgent } from "../codex/codex-agent.js";
import type { CodexRunner } from "../codex/codex-app-server.js";
import { createTurnRelay } from "../daemon-tools/turn-relay.js";
import { acpTerminalShell } from "../acp/acp-terminal.js";
import { createPiAgent } from "../pi/pi-agent.js";
import type { PiSpawn } from "../pi/pi-rpc.js";

// What a Codex and a Pi turn's ending does with the commands it left in their panes, over real processes. Both CLIs stop
// a command by SIGKILL to its process group, so no wrapper is left to close the pane: here none ever ran, and each pane
// is a runner leading a session of its own, as the one bin/tmux-run opens does.

// The wrapper is absent in CI, where the turn would then run its commands outside any pane.
jest.doMock("node:fs", () => {
    const actual = { ...fsOriginal };
    return { ...actual, existsSync: (path: import("node:fs").PathLike) => path === TMUX_RUN_BIN || actual.existsSync(path) };
});
beforeEach(() => stubEnv("INTENTIC_AGENT_TMUX", "1"));

const actors = memoryFleet().conversations;
const cards = parkedCards(actors);
const SESSION = "3f2a9b1c-0000-0000-0000-000000000000";
const COMMAND = "sleep 60";

const dirs: string[] = [];
const leaders: number[] = [];
afterEach(() => {
    unstubAllEnvs();
    for (const pid of leaders.splice(0)) {
        try {
            process.kill(-pid, "SIGKILL");
        } catch {
            // the session already ended, which is what most tests here make happen.
        }
    }
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

// Whether anything of the group `pid` leads still runs. Read from /proc, since signal 0 also reaches the dead: what the
// pane ran is left to PID 1, and a CI job container's (`tail -f /dev/null`) never reaps it.
const alive = (pid: number): boolean =>
    readdirSync("/proc").some((entry) => {
        if (!/^\d+$/u.test(entry)) {
            return false;
        }
        try {
            const stat = parseProcStat(readFileSync(`/proc/${entry}/stat`, "utf8"));
            return stat?.pgrp === pid && stat.zombie !== true;
        } catch {
            // it ended between the listing and the read.
            return false;
        }
    });
// Whether the pane and everything it ran is over within a stop's grace.
const gone = async (pid: number): Promise<boolean> => {
    await waitFor(() => expect(alive(pid)).toBe(false), { timeout: 4_000, interval: 20 }).catch(() => undefined);
    return !alive(pid);
};

// A session of its own running bash with `argv`, as a pane's root process leads one.
const pane = (...argv: readonly string[]): number => {
    const child = spawn("bash", argv, { detached: true, stdio: "ignore" });
    child.unref();
    if (child.pid === undefined) {
        throw new Error("the pane did not start");
    }
    leaders.push(child.pid);
    return child.pid;
};

// The pane bin/tmux-run would open for the run in `dir`: its command file, then its runner.
const opened = (dir: string): number => {
    dirs.push(dir);
    writeFileSync(join(dir, "cmd"), `${COMMAND}\n`);
    writeFileSync(join(dir, "out"), "");
    writeFileSync(join(dir, "runner"), `bash ${dir}/cmd\ncode=$?\necho "$code" > ${dir}/status\nexit $code\n`);
    return pane(join(dir, "runner"));
};

// The run dir a rewritten line names with `-f`.
const InputSchema = z.object({ input: z.object({ command: z.string() }) });
const dirOf = (answer: unknown): string => dirname((/ -f (\S+) /u.exec(InputSchema.parse(answer).input.command)?.[1] ?? "").replaceAll("'", ""));

// One turn's shell as its CLI uses it: a call on its way to the pane, answering its run dir, and that call's result.
interface Shell {
    readonly call: (id: string) => Promise<string>;
    readonly returned: (id: string, result: string) => Promise<void>;
}
type Turn = (conversationId: string, signal: AbortSignal, during: (shell: Shell) => Promise<void>) => Promise<void>;

const drain = async (events: AsyncGenerator<AgentEvent>): Promise<void> => {
    const kinds: string[] = [];
    for await (const event of events) {
        kinds.push(event.kind);
    }
    expect(kinds.at(-1)).toBe("done");
};

const codex: Turn = async (conversationId, signal, during) => {
    const relay = createTurnRelay();
    const runner: CodexRunner = async function* () {
        const bash = { tool: "Bash", input: { command: COMMAND }, session: SESSION, cwd: WORKSPACE_ROOT };
        await during({
            call: async (id) => dirOf(await relay.gateHooks()?.settle?.({ ...bash, id }, { decision: "allow" }, false)),
            returned: async (id, result) => void (await relay.gateHooks()?.afterTool?.({ ...bash, id, result })),
        });
        yield { type: "turn.started" };
    };
    await drain(
        createCodexAgent({ codexHome: "/home", runner })({
            execution: unstubbed("execution", {}),
            spec: { prompt: "p", cwd: WORKSPACE_ROOT, conversationId },
            policy: {},
            tools: { remote: [{ name: "gate", url: "http://127.0.0.1:8787/mcp/gate" }] },
            credential: { kind: "container" },
            hooks: { cards, relay, backgroundJobs: { conversationId, profile: {}, conversations: actors } },
            signal,
        }),
    );
};

const pi: Turn = async (conversationId, signal, during) => {
    const spawnPi: PiSpawn = async (_config, launch, handlers) => {
        const post = (path: string, payload: Parameters<NonNullable<typeof launch.hooks>[string]["answer"]>[0]) => launch.hooks?.[path]?.answer(payload);
        const bash = { tool: "bash", input: { command: COMMAND } };
        await post("/ready", {});
        return {
            mcpMounted: false,
            request: async ({ type }) => {
                if (type === "prompt") {
                    await during({
                        call: async (id) => dirOf(await post("/tool-call", { ...bash, id })),
                        returned: async (id, result) => void (await post("/tool-result", { ...bash, id, content: [{ type: "text", text: result }] })),
                    });
                    setTimeout(() => handlers.onEvent({ type: "agent_settled" }), 0);
                }
                return { success: true, ...(type === "get_state" ? { data: { sessionFile: `/s/1_${SESSION}.jsonl` } } : {}) };
            },
            send: () => {},
            alive: () => true,
            stderrTail: () => "",
            kill: () => {},
        };
    };
    await drain(
        createPiAgent(spawnPi)(
            { command: "pi" },
            {
                execution: unstubbed("execution", {}),
                spec: { prompt: "p", cwd: WORKSPACE_ROOT, conversationId },
                policy: {},
                tools: {},
                credential: { kind: "container" },
                hooks: { cards, backgroundJobs: { conversationId, profile: {}, conversations: actors } },
                signal,
            },
        ),
    );
};

const stillRunning = (dir: string): string => `\n--- command still running in tmux window run · output so far: ${dir}/out\n`;

describe.each<[string, Turn]>([
    ["codex", codex],
    ["pi", pi],
])("a %s turn", (runtime, turn) => {
    test("stopped with a command in its pane ends the pane and what it runs", async () => {
        const stop = new AbortController();
        let open = 0;
        await turn(`open-${runtime}-stopped`, stop.signal, async (shell) => {
            open = opened(await shell.call("c1"));
            stop.abort();
        });
        expect(await gone(open)).toBe(true);
    });

    test("ending by itself with a command still open ends it too", async () => {
        let open = 0;
        await turn(`open-${runtime}-ended`, new AbortController().signal, async (shell) => {
            open = opened(await shell.call("c1"));
        });
        expect(await gone(open)).toBe(true);
    });

    test("stopped as tmux opens the pane ends the pane that then appears", async () => {
        const stop = new AbortController();
        let dir = "";
        await turn(`open-${runtime}-opening`, stop.signal, async (shell) => {
            dir = await shell.call("c1");
            writeFileSync(join(dir, "cmd"), `${COMMAND}\n`);
            stop.abort();
        });
        await sleep(100);
        expect(await gone(opened(dir))).toBe(true);
    });

    // Each beside an open command, whose end says the turn's ending has done its work.
    test("stopped leaves a command that outlived its window, a kept job, the person's terminal and another conversation's run", async () => {
        const conversationId = `open-${runtime}-spared`;
        const stop = new AbortController();
        const jobOf = (owner: string): BackgroundJob => openJobNow({ conversationId: owner, profile: {}, conversations: actors }, { command: COMMAND, session: "agent-3f2a9b1c" })!;
        const kept = jobOf(conversationId);
        expect(keepBackgroundJob(actors, conversationId, kept.id, "their dev server")).toBe("kept");
        const others = mkdtempSync(join(tmpdir(), "intentic-run-"));
        const spared: Record<string, number> = {
            kept: opened(kept.dir),
            filed: opened(jobOf(conversationId).dir),
            "another conversation's job": opened(jobOf(`${conversationId}-other`).dir),
            "another conversation's command": opened(others),
            "the person's terminal": pane("-c", `${COMMAND}; true`),
        };
        let open = 0;
        await turn(conversationId, stop.signal, async (shell) => {
            const overran = await shell.call("overran");
            spared["overran"] = opened(overran);
            await shell.returned("overran", stillRunning(overran));
            expect(runningJobsOf(actors, conversationId).map((job) => job.dir)).toContain(overran);
            open = opened(await shell.call("open"));
            stop.abort();
        });
        expect(await gone(open)).toBe(true);
        await sleep(700);
        expect(Object.entries(spared).filter(([, pid]) => !alive(pid))).toEqual([]);
    });

    test("ending by itself leaves a command its wrapper already returned early to run on, and one that finished as it was", async () => {
        let letGo = 0;
        let open = 0;
        await turn(`open-${runtime}-let-go`, new AbortController().signal, async (shell) => {
            const dir = await shell.call("let-go");
            letGo = opened(dir);
            // What bin/tmux-run writes as it returns early, here with no word of it reaching the daemon.
            writeFileSync(join(dir, "shown"), "0\n");
            const finished = await shell.call("finished");
            dirs.push(finished);
            await shell.returned("finished", "ok\n");
            open = opened(await shell.call("open"));
        });
        expect(await gone(open)).toBe(true);
        await sleep(700);
        expect(alive(letGo)).toBe(true);
    });
});

// The wrapper of a command that outlives its window has already returned, so the agent's terminal holds nothing to end.
test("an acp turn stopped ends a command its wrapper already returned early, and one that ends by itself does not", async () => {
    const letGo = async (ended: AbortSignal): Promise<number> => {
        const shell = acpTerminalShell(
            { spec: { prompt: "p", cwd: WORKSPACE_ROOT, conversationId: "open-acp" }, tools: {}, signal: ended },
            SESSION,
            true,
            ended,
        );
        const { command } = await shell.prepare({ sessionId: SESSION, command: COMMAND });
        const dir = dirOf({ input: { command } });
        const pid = opened(dir);
        writeFileSync(join(dir, "shown"), "0\n");
        await shell.dispose();
        return pid;
    };
    const stop = new AbortController();
    const [stopped, finished] = [await letGo(stop.signal), await letGo(new AbortController().signal)];
    stop.abort();
    expect(await gone(stopped)).toBe(true);
    expect(alive(finished)).toBe(true);
});
