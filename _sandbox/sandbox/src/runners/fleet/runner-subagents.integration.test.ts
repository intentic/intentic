import { type ServerType, serve } from "@hono/node-server";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { sleep } from "@intentic/base/async";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { Hono } from "hono";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server,type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppEnv } from "../../app-env.js";
import { STEER_HEARD } from "../../conversations/actor/conversation-holdings.js";
import { ROSTER } from "../../conversations/actor/subagent-roster.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { type ChildSpawnAsk, type ChildSupervisor, childSupervisor, resetChildrenForTest, spawnChild } from "../../agent/subagents/children.js";
import { openSpawnedChild, settleSpawnedChild } from "../../agent/subagents/subagents.js";
import { type ServerTool, subagentMoves } from "../../agent/subagents/waiting/moves.js";
import { subagentWaitServer } from "../../agent/subagents/waiting/subagent-wait.js";
import { backgroundJobSessions, noteJobShell } from "../../agent/tools/jobs/background-jobs.js";
import { openJobNow } from "../../agent/tools/jobs/background-jobs.testing.js";
import { callDeadlineMs, parentRoute } from "../../agent/subagents/waiting/parent-forward.js";
import { parentSubagentCall } from "./parent-subagents.js";
import { receiptedSupervisor } from "../../agent/subagents/retries/call-receipts.js";
import { pino } from "pino";
import { parentMovesFor, runnerSubagentsDoor } from "./runner-subagents.routes.js";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { Services } from "../../composition.js";
import type { ResultSchema } from "../../agent/subagents/child-result.js";
import { conversationEntry } from "../../conversations/registry/agents-store.testing.js";
import { spawnServices } from "../../harness/spawn-services.testing.js";
import { drivenBy } from "../../seams/turn-starter.testing.js";
import type { TurnInput } from "../../seams/turn-starter.js";
import { opt } from "../../opt.js";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { dispatchedResultDoor, fileDispatchedChild } from "../held-turns/dispatched-child-notes.js";

/* A turn the parent placed on a runner supervises its subagents at the parent: both halves over real HTTP. The runner's
   `subagents` server (subagent-wait.ts, wrapped by agent/subagents/waiting/parent-forward.ts) hands each children tool to the parent's door
   (runner-subagents.routes.ts), which runs the very tool handlers over the parent's own registry: a child spawned from the
   runner's turn is the parent's, and a wait parks on the parent's roster. A conversation the parent did not place there,
   and a parent too old for the door, are served on the runner; a parent out of reach is said as such. */

const PLACED = "fair-sage-ey2r";
const CHILD = "sub-quiet-oak-11aa";
// A child a runner turn spawned on the runner itself, while its parent was too old for the door.
const RUNNER_CHILD = "sub-runner-own-22bb";

// How long the parent's door is silent before it starts a wait's answer.
const BEAT_MS = 25;

let parent: ServerType;
let parentUrl: string;
// Set by a test to stand the parent in for one too old to have the door: every path a bare 404.
let doorless = false;
let logsDir: string;

// The parent's own registry, and the spawns its children engine took.
let parentFleet: ReturnType<typeof memoryFleet>;
let parentSpawns: ChildSpawnAsk[];
// The children the parent was told to send words to.
let parentSends: string[];
let parentWaitsBegun: number;
let parentWaitsEnded: number;
const LONG_REPORT = `Done.\n${"line of the report\n".repeat(2_000)}The end.`;

const parentSupervisor = (): ChildSupervisor =>
    unstubbed<ChildSupervisor>("parent children", {
        spawn: async (spec) => {
            parentSpawns.push(spec);
            openSpawnedChild({ conversationId: PLACED, conversations: parentFleet.conversations, subagentsDir: undefined }, { id: CHILD, description: spec.description ?? "task" });
            return { ok: true, id: CHILD };
        },
        send: async (childId) => {
            parentSends.push(childId);
            return { ok: false, message: `No subagent of this conversation is \`${childId}\`.` };
        },
        pendingQuestion: () => undefined,
        report: (childId) => (childId === CHILD ? LONG_REPORT : undefined),
        landing: () => undefined,
        machine: () => undefined,
        result: () => undefined,
    });

// The tools a turn of the conversation gets at the parent, with each wait's end counted, so a test can see the runner's
// dropped link end the wait parked at the parent.
// Its spawn, send and cancel answered once per runner call id, as the door's own tools are (runner-subagents.routes.ts).
const parentTools = (conversationId: string, signal: AbortSignal, callId?: string): readonly ServerTool[] =>
    subagentMoves({
        conversationId,
        conversations: parentFleet.conversations,
        signal,
        children: receiptedSupervisor({ conversations: parentFleet.conversations, historyRoot: logsDir, logger: pino({ level: "silent" }) }, conversationId, callId, parentSupervisor()),
        wholeReports: true,
        appearMs: BEAT_MS,
    }).map((tool) =>
        tool.name === "wait"
            ? {
                  ...tool,
                  handler: async (args, extra) => {
                      parentWaitsBegun += 1;
                      try {
                          return await tool.handler(args, extra);
                      } finally {
                          parentWaitsEnded += 1;
                      }
                  },
              }
            : tool,
    );

const parentApp = (): Hono<AppEnv> => {
    const services = {
        runners: { verify: async (token: string | undefined) => (token === "omen-token" ? { kind: "enrolled", id: "omen" } : { kind: "unknown" }) },
        agents: {
            entry: (id: string) =>
                id === PLACED ? { id, placement: { kind: "worktree", runner: "omen", repos: [] } } : { id, placement: { kind: "main" } },
        },
    };
    const app = new Hono<AppEnv>();
    app.use(async (c, next) => (doorless ? c.text("Not Found", 404) : await next()));
    // SAFETY: the door reads only the two services stubbed above.
    app.post("/system/runners/subagents/:tool", runnerSubagentsDoor(services as never, parentTools, BEAT_MS));
    return app;
};

beforeAll(async () => {
    parent = await new Promise<ServerType>((resolve) => {
        const server = serve({ fetch: parentApp().fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(server));
    });
    // SAFETY: a server listening on TCP returns an AddressInfo.
    parentUrl = `http://127.0.0.1:${(parent.address() as AddressInfo).port}`;
});

afterAll(async () => {
    await new Promise<void>((resolve) => parent.close(() => resolve()));
});

beforeEach(() => {
    doorless = false;
    parentFleet = memoryFleet();
    parentSpawns = [];
    parentSends = [];
    parentWaitsBegun = 0;
    parentWaitsEnded = 0;
    logsDir = mkdtempSync(join(tmpdir(), "intentic-runner-logs-"));
});

afterEach(() => {
    rmSync(logsDir, { recursive: true, force: true });
});

// A tool call's answer, as the server's JSON-RPC reply carries it.
interface Reply {
    readonly id?: number;
    readonly result?: { readonly content?: readonly { readonly text: string }[] };
}

interface Transport {
    start: () => Promise<void>;
    close: () => Promise<void>;
    send: (message: Reply) => Promise<void>;
    onmessage?: (message: unknown) => void;
}

const connectable = (value: unknown): value is { connect: (transport: Transport) => Promise<void> } =>
    typeof value === "object" && value !== null && "connect" in value && typeof value.connect === "function";

// Drives the server over its public connect(), as the CLI does; answers each call with its text blocks.
const connect = async (server: McpSdkServerConfigWithInstance): Promise<(name: string, args: object) => Promise<readonly string[]>> => {
    const pending = new Map<number, (reply: Reply) => void>();
    const transport: Transport = {
        start: async () => undefined,
        close: async () => undefined,
        send: async (message) => {
            if (message.id !== undefined) {
                pending.get(message.id)?.(message);
            }
        },
    };
    const instance: unknown = server.instance;
    if (!connectable(instance)) {
        throw new Error("the SDK's server instance has no connect");
    }
    await instance.connect(transport);
    let next = 0;
    return async (name, args) => {
        next += 1;
        const id = next;
        const reply = await new Promise<Reply>((resolve) => {
            pending.set(id, resolve);
            transport.onmessage?.({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
        });
        return reply.result?.content?.map((block) => block.text) ?? [];
    };
};

// The runner: a turn of `conversationId` with its own registry and children engine, its server wrapped as runner mode
// mounts it (harness-servers.ts subagentsServerFor).
interface RunnerTurn {
    readonly call: (name: string, args: object) => Promise<readonly string[]>;
    readonly fleet: ReturnType<typeof memoryFleet>;
    readonly localSpawns: ChildSpawnAsk[];
    readonly localSends: string[];
    readonly warned: string[];
    // How long each wait the route made here was told to look for a name it does not know; undefined is its usual seconds.
    readonly patience: (number | undefined)[];
    readonly stop: () => void;
}

const runnerTurn = async (conversationId: string, url = parentUrl, toldOld = new Set<string>(), token = "omen-token"): Promise<RunnerTurn> => {
    const fleet = memoryFleet();
    const localSpawns: ChildSpawnAsk[] = [];
    const localSends: string[] = [];
    const warned: string[] = [];
    const turn = new AbortController();
    const children = unstubbed<ChildSupervisor>("runner children", {
        spawn: async (spec) => {
            localSpawns.push(spec);
            // Filed on this runner's own roster, as spawnChild files a child it spawned here.
            openSpawnedChild({ conversationId, conversations: fleet.conversations, subagentsDir: undefined }, { id: RUNNER_CHILD, description: "task" });
            return { ok: true, id: RUNNER_CHILD };
        },
        send: async (childId) => {
            localSends.push(childId);
            return { ok: true };
        },
    });
    const patience: (number | undefined)[] = [];
    const route = parentRoute({
        conversationId,
        call: parentSubagentCall({ parentUrl: url, id: "omen", token, enrolledAt: 0 }),
        conversations: fleet.conversations,
        signal: turn.signal,
        logsDir,
        cwd: logsDir,
        logger: {
            warn: (_data: object, message?: string) => {
                warned.push(message ?? "");
            },
        },
        toldOld,
        cutOff: new Map(),
    });
    const server = subagentWaitServer({ conversationId, conversations: fleet.conversations, signal: turn.signal, children, logsDir }, (moves, waitOn) =>
        route(moves, (signal, appearMs) => {
            patience.push(appearMs);
            return waitOn(signal, appearMs);
        }),
    );
    return { call: await connect(server), fleet, localSpawns, localSends, warned, patience, stop: () => turn.abort() };
};

// A turn that spawned CHILD at the parent and waits: resolves once that wait is parked at the parent.
const waitingOn = async (args: object, runner?: RunnerTurn): Promise<{ readonly runner: RunnerTurn; readonly waiting: Promise<Record<string, unknown>> }> => {
    const turn = runner ?? (await runnerTurn(PLACED));
    await turn.call("spawn", SPAWN);
    const waiting = turn.call("wait", { timeoutSeconds: 30, ...args }).then(([answer]) => json(answer));
    await waitFor(() => expect(parentWaitsBegun).toBe(1), SETTLES);
    return { runner: turn, waiting };
};
const parentWaitEnds = () => waitFor(() => expect(parentWaitsEnded).toBe(1), SETTLES);

const SPAWN = { prompt: "Fix the flaky test", provider: "claude", model: "opus", description: "flaky test" };
// SAFETY: every tool here answers one JSON text block; toMatchObject checks each field read.
const json = (text: string | undefined): Record<string, unknown> => JSON.parse(text ?? "null") as Record<string, unknown>;

test("a spawn from a turn the parent placed on the runner is the parent's child, not the runner's", async () => {
    const runner = await runnerTurn(PLACED);
    const answer = await runner.call("spawn", SPAWN);
    expect(json(answer[0])).toMatchObject({ ok: true, child: CHILD });
    expect(parentSpawns).toMatchObject([{ prompt: "Fix the flaky test", provider: "claude", model: "opus" }]);
    expect(runner.localSpawns).toEqual([]);
    // On the parent's roster, under the conversation that spawned it; none on the runner's.
    expect(parentFleet.conversations.holdings(ROSTER).get(CHILD)?.conversationId).toBe(PLACED);
    expect(runner.fleet.conversations.holdings(ROSTER).get(CHILD)).toBeUndefined();
});

test("a wait on that child parks at the parent and hands its report over, bounded on the runner where the rest is kept", async () => {
    const { waiting } = await waitingOn({ target: CHILD });
    settleSpawnedChild(parentFleet.conversations, CHILD, { status: "completed", report: "Done." });
    const answer = await waiting;
    expect(answer).toMatchObject({ outcome: "finished", agent: { id: CHILD, status: "completed" } });
    const report = String(answer["report"]);
    // Cut on the runner, with a handle under the runner's own logs, never the parent's.
    expect(report).toContain("The end.");
    expect(report).toContain(`retrieve-output ${logsDir}`);
    expect(report.length).toBeLessThan(LONG_REPORT.length);
});

test("words said into the runner's turn, or its stop, hand a forwarded wait back and end it at the parent", async () => {
    const steered = await waitingOn({ target: CHILD });
    for (const heard of steered.runner.fleet.conversations.holdings(STEER_HEARD).of(PLACED)) {
        heard();
    }
    expect(await steered.waiting).toMatchObject({ outcome: "message" });
    await parentWaitEnds();
    parentWaitsBegun = 0;
    parentWaitsEnded = 0;
    const stopped = await waitingOn({ target: CHILD });
    stopped.runner.stop();
    expect(await stopped.waiting).toMatchObject({ outcome: "aborted" });
    await parentWaitEnds();
});

/* 2026-12-28: `agents wait <child> --timeout 600` on a runner came back after 125 s with "it answered 524" while the child
   worked on: the parent said nothing until the wait ended, and the proxy in front of it gave up on the silence. */
test("a wait outlives a proxy that gives up on a silent parent, and one hung up on after that still ends there", async () => {
    const PATIENCE_MS = 8 * BEAT_MS;
    const proxy = serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: async (request) => {
            const url = new URL(request.url);
            const asked = fetch(`${parentUrl}${url.pathname}`, { method: request.method, headers: request.headers, body: await request.text(), signal: request.signal });
            return (await Promise.race([asked, sleep(PATIENCE_MS)])) ?? new Response("a timeout occurred", { status: 524 });
        },
    });
    await new Promise<void>((resolve) => proxy.once("listening", resolve));
    try {
        // SAFETY: a server listening on TCP returns an AddressInfo.
        const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
        const patient = await waitingOn({ target: CHILD }, await runnerTurn(PLACED, url));
        await sleep(2 * PATIENCE_MS);
        settleSpawnedChild(parentFleet.conversations, CHILD, { status: "completed", report: "Done." });
        expect(await patient.waiting).toMatchObject({ outcome: "finished", agent: { id: CHILD, status: "completed" } });
        await parentWaitEnds();
        parentWaitsBegun = 0;
        parentWaitsEnded = 0;
        parentFleet = memoryFleet();
        const left = await waitingOn({ target: CHILD }, await runnerTurn(PLACED, url));
        await sleep(2 * PATIENCE_MS);
        left.runner.stop();
        expect(await left.waiting).toMatchObject({ outcome: "aborted" });
        await parentWaitEnds();
    } finally {
        await new Promise<void>((resolve) => proxy.close(() => resolve()));
    }
});

// A background command this runner's turn runs, by the id its Bash call returned; finish() writes its exit.
const commandOn = (runner: RunnerTurn, id: string) => {
    const job = openJobNow({ conversationId: PLACED, profile: {}, conversations: runner.fleet.conversations }, { command: "build", session: "agent-x", toolUseId: `${id}-call` });
    if (job === undefined) {
        throw new Error("job not filed");
    }
    noteJobShell(runner.fleet.conversations, `${id}-call`, id);
    return { finish: () => writeFileSync(join(job.dir, "status"), "0\n"), [Symbol.dispose]: () => rmSync(job.dir, { recursive: true, force: true }) };
};

test("a wait on a background command the turn runs on the runner is waited on there", async () => {
    const runner = await runnerTurn(PLACED);
    using build = commandOn(runner, "bash-build");
    build.finish();
    expect(json((await runner.call("wait", { target: "bash-build", timeoutSeconds: 5 }))[0])).toMatchObject({ outcome: "finished", job: { id: "bash-build", exitCode: 0 } });
    expect(parentWaitsBegun).toBe(0);
});

/* 2026-12-28: one of these came back `unknown-target` after ten seconds on 9 of 52 waits of a day's work on a runner: the
   terminal pass had forgotten the ended command, so its name went to the parent, and then was looked for here again. */
test("a command that ended while the turn worked on is still answered on the runner, by a wait and by a stop", async () => {
    const runner = await runnerTurn(PLACED);
    using build = commandOn(runner, "bash-build");
    build.finish();
    backgroundJobSessions(runner.fleet.conversations);
    expect(json((await runner.call("wait", { target: "bash-build", timeoutSeconds: 5 }))[0])).toMatchObject({ outcome: "finished", job: { id: "bash-build", exitCode: 0 } });
    expect(json((await runner.call("stop", { target: "bash-build" }))[0])).toMatchObject({ ok: true, outcome: "ended", job: { exitCode: 0 } });
    expect(parentWaitsBegun).toBe(0);
});

test("a name neither side knows is given its time to appear at the parent alone", async () => {
    const runner = await runnerTurn(PLACED);
    expect(json((await runner.call("wait", { target: "bash-never", timeoutSeconds: 5 }))[0])).toMatchObject({ outcome: "unknown-target" });
    expect(parentWaitsEnded).toBe(1);
    expect(runner.patience).toEqual([0]);
});

test.each<[string, object, object]>([
    ["any", { target: "any" }, { job: { id: "bash-build", exitCode: 0 } }],
    ["both by name", { targets: ["bash-build", CHILD] }, { jobs: [{ id: "bash-build", exitCode: 0 }] }],
])("a wait on a command here and the parent's child, %s, ends with the command and lets the parent's wait go", async (_how, targets, ended) => {
    const runner = await runnerTurn(PLACED);
    using build = commandOn(runner, "bash-build");
    const { waiting } = await waitingOn(targets, runner);
    build.finish();
    expect(await waiting).toMatchObject({ outcome: "finished", ...ended });
    await parentWaitEnds();
});

test("a wait on \"any\" with a command running here answers when the parent's child ends first", async () => {
    const runner = await runnerTurn(PLACED);
    using build = commandOn(runner, "bash-build");
    const { waiting } = await waitingOn({ target: "any" }, runner);
    settleSpawnedChild(parentFleet.conversations, CHILD, { status: "completed", report: "Done." });
    expect(await waiting).toMatchObject({ outcome: "finished", agent: { id: CHILD } });
    build.finish();
});

test("a conversation the parent did not place on this runner, or a token it refuses, keeps the subagents on the runner", async () => {
    for (const runner of [await runnerTurn("runner-own-convo"), await runnerTurn(PLACED, parentUrl, new Set(), "revoked")]) {
        expect(json((await runner.call("spawn", SPAWN))[0])).toMatchObject({ ok: true, child: RUNNER_CHILD });
    }
    expect(parentSpawns).toEqual([]);
});

test("a parent too old for the door leaves the tools on the runner, and the turn is told once", async () => {
    doorless = true;
    const toldOld = new Set<string>();
    const runner = await runnerTurn(PLACED, parentUrl, toldOld);
    const first = await runner.call("spawn", SPAWN);
    expect(json(first[0])).toMatchObject({ ok: true, child: RUNNER_CHILD });
    expect(first[1]).toContain("too old");
    const second = await runner.call("spawn", SPAWN);
    expect(second).toHaveLength(1);
    expect(runner.localSpawns).toHaveLength(2);
    expect(runner.warned).toHaveLength(2);
});

test("a parent out of reach, or a link dropped mid-call, is said as such and nothing is done on the runner in its place", async () => {
    const gone = await runnerTurn(PLACED, "http://127.0.0.1:1");
    expect(json((await gone.call("spawn", SPAWN))[0])).toMatchObject({ ok: false, outcome: "unreachable" });
    expect(gone.localSpawns).toEqual([]);
    // A parent that takes the connection and drops it.
    const dropping: Server = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => dropping.listen(0, "127.0.0.1", resolve));
    try {
        // SAFETY: a server listening on TCP returns an AddressInfo.
        const dropped = await runnerTurn(PLACED, `http://127.0.0.1:${(dropping.address() as AddressInfo).port}`);
        expect(json((await dropped.call("wait", { target: CHILD, timeoutSeconds: 5 }))[0])).toMatchObject({ ok: false, outcome: "unreachable" });
    } finally {
        await new Promise<void>((resolve) => dropping.close(() => resolve()));
    }
});

test("each call gives the parent its own wait's time and a margin to answer", () => {
    expect(callDeadlineMs("wait", {})).toBe(660_000);
    expect(callDeadlineMs("wait", { timeoutSeconds: 99_999 })).toBe(1_860_000);
    expect(callDeadlineMs("fanout_status", { waitSeconds: 30 })).toBe(90_000);
    expect(callDeadlineMs("spawn", {})).toBe(300_000);
});

test("a child the runner spawned itself under an older parent is still sent to on the runner once the parent has the door", async () => {
    doorless = true;
    const runner = await runnerTurn(PLACED);
    expect(json((await runner.call("spawn", SPAWN))[0])).toMatchObject({ ok: true, child: RUNNER_CHILD });
    doorless = false;
    expect(json((await runner.call("send", { to: RUNNER_CHILD, message: "Also fix the lint." }))[0])).toMatchObject({ ok: true });
    expect(runner.localSends).toEqual([RUNNER_CHILD]);
    expect(parentSends).toEqual([]);
    // The parent's own child still goes to the parent.
    await runner.call("spawn", SPAWN);
    await runner.call("send", { to: CHILD, message: "And the docs." });
    expect(parentSends).toEqual([CHILD]);
});


/* 2026-11-24: a link that drops after the parent took a spawn, but before its answer reached the runner, left the turn to
   retry it as a new call, which started a second child. The retry now goes out as the same call, answered from its
   receipt. */
test("a spawn retried after the link dropped on its answer is answered with the child it started, not a second one", async () => {
    let dropNext = true;
    const flaky = serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch: async (request) => {
            const url = new URL(request.url);
            const answer = await fetch(`${parentUrl}${url.pathname}`, { method: request.method, headers: request.headers, body: await request.text() });
            if (dropNext) {
                dropNext = false;
                // The parent acted; the answer is lost on the way back.
                return new Response("bad gateway", { status: 502 });
            }
            return answer;
        },
    });
    await new Promise<void>((resolve) => flaky.once("listening", resolve));
    try {
        // SAFETY: a server listening on TCP returns an AddressInfo.
        const runner = await runnerTurn(PLACED, `http://127.0.0.1:${(flaky.address() as AddressInfo).port}`);
        const cut = json((await runner.call("spawn", SPAWN))[0]);
        expect(cut).toMatchObject({ ok: false, outcome: "unreachable", message: expect.stringContaining("exactly the same arguments") });
        expect(parentSpawns).toHaveLength(1);
        const retried = json((await runner.call("spawn", SPAWN))[0]);
        expect(retried).toMatchObject({ ok: true, child: CHILD, note: expect.stringContaining("nothing was done again") });
        expect(parentSpawns).toHaveLength(1);
        // Answered, the call is done with: the same ask again is a new spawn.
        await runner.call("spawn", SPAWN);
        expect(parentSpawns).toHaveLength(2);
    } finally {
        await new Promise<void>((resolve) => flaky.close(() => resolve()));
    }
});

/* 2026-12-08: every child placed on a runner with a result schema (four over 15 days) went without its `result` tool: the
   runner holds no record of the child to mount it from. The dispatch now sends the schema with the turn
   (runner-dispatch.ts), the runner mounts the tool from it (held-turns/dispatched-child-notes.ts), and the tool is one
   the parent runs: the value is filed on the parent's record of the child, where the end of the child's turn reads it. */
describe("a child the parent placed on the runner with a result schema", () => {
    const VERDICT: ResultSchema = {
        type: "object",
        properties: { verdict: { type: "string", enum: ["real", "false-positive"] }, line: { type: "integer" } },
        required: ["verdict", "line"],
        additionalProperties: false,
    };
    const PARENT = { conversationId: "conv-parent", cwd: WORKSPACE_ROOT };

    // The runner's turn of a child dispatched with VERDICT: filed as runner-service.ts files a dispatched turn, its
    // `subagents` server mounted as harness-servers.ts mounts it there, handing the parent's tools to the parent at `url`.
    const runnerChildTurn = async (childId: string, url: string, signal: AbortSignal): Promise<(name: string, args: object) => Promise<readonly string[]>> => {
        const fleet = memoryFleet();
        fileDispatchedChild(fleet.conversations, { conversationId: childId, resultSchema: VERDICT });
        const server = subagentWaitServer(
            { conversationId: childId, conversations: fleet.conversations, signal, logsDir, ...opt("result", dispatchedResultDoor(fleet.conversations, childId)) },
            parentRoute({
                conversationId: childId,
                call: parentSubagentCall({ parentUrl: url, id: "omen", token: "omen-token", enrolledAt: 0 }),
                conversations: fleet.conversations,
                signal,
                logsDir,
                cwd: logsDir,
                logger: { warn: () => undefined },
                toldOld: new Set(),
                cutOff: new Map(),
            }),
        );
        return connect(server);
    };

    test("hands its value through the door to the parent's record of it, and the parent's wait returns the value", async () => {
        const actors = memoryFleet().conversations;
        resetChildrenForTest(actors);
        let doorUrl = "";
        const answers: string[] = [];
        // The child's turn, standing in for the dispatch: it runs on the runner, calls `result` there, and ends with a
        // closing message holding no JSON, so the value can only have come through the tool.
        const body = async function* (input: TurnInput, signal: AbortSignal | undefined): AsyncGenerator<AgentEvent> {
            const call = await runnerChildTurn(input.conversationId ?? "", doorUrl, signal ?? new AbortController().signal);
            answers.push(...(await call("result", { value: { verdict: "real", line: 41 } })));
            yield { kind: "delta", text: "It is real: the bound is off by one." };
            yield { kind: "text_end" };
            yield { kind: "done" };
        };
        const services = drivenBy(spawnServices({}, [], actors), body);
        // The parent's door as production mounts it, over the parent's own records; every child it spawns runs on omen.
        const door = unstubbed<Services>("door services", {
            ...services,
            runners: unstubbed<Services["runners"]>("runners", {
                verify: async (token) => (token === "omen-token" ? { kind: "enrolled", id: "omen", card: "runner-omen" } : { kind: "unknown" }),
            }),
            agents: unstubbed<Services["agents"]>("agents", {
                entry: (id) => conversationEntry({ id, placement: id === PARENT.conversationId ? { kind: "main" } : { kind: "worktree", branch: `agent/${id}`, runner: "omen", repos: [] } }),
            }),
            agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { conversationDir: () => PARENT.cwd }),
            linkedChildren: unstubbed<Services["linkedChildren"]>("linkedChildren", { owns: () => false }),
        });
        const app = new Hono<AppEnv>();
        app.post("/system/runners/subagents/:tool", runnerSubagentsDoor(door, parentMovesFor(door)));
        const server = await new Promise<ServerType>((resolve) => {
            const started = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(started));
        });
        // SAFETY: a server listening on TCP returns an AddressInfo.
        doorUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        try {
            const spawned = await spawnChild(services, PARENT, { prompt: "Verify finding 3", provider: "claude", model: "claude-sonnet-4-6", result: { schema: VERDICT } });
            if (!spawned.ok) {
                throw new Error(spawned.message);
            }
            const parentTurn = new AbortController();
            const parentWait = await connect(
                subagentWaitServer({ conversationId: PARENT.conversationId, conversations: actors, signal: parentTurn.signal, children: childSupervisor(door, PARENT), logsDir }),
            );
            const waited = json((await parentWait("wait", { target: spawned.id, timeoutSeconds: 10 }))[0]);
            expect(json(answers[0])).toMatchObject({ ok: true });
            expect(waited).toMatchObject({ outcome: "finished", result: { verdict: "real", line: 41 } });
        } finally {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    });

    test("where the parent takes no result, the runner records nothing and says how to hand the value over instead", async () => {
        doorless = true;
        const call = await runnerChildTurn(PLACED, parentUrl, new AbortController().signal);
        expect(json((await call("result", { value: { verdict: "real", line: 41 } }))[0])).toMatchObject({
            ok: false,
            message: expect.stringContaining("as JSON at the end of your closing message"),
        });
    });

    test("a later turn dispatched without a schema mounts no result tool", () => {
        const fleet = memoryFleet();
        fileDispatchedChild(fleet.conversations, { conversationId: CHILD, resultSchema: VERDICT });
        expect(dispatchedResultDoor(fleet.conversations, CHILD)?.schema).toEqual(VERDICT);
        fileDispatchedChild(fleet.conversations, { conversationId: CHILD });
        expect(dispatchedResultDoor(fleet.conversations, CHILD)).toBeUndefined();
    });
});
