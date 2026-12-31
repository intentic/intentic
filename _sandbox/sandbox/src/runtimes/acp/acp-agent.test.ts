import { type McpServer, methods, type NewSessionRequest } from "@agentclientprotocol/sdk/unstable";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { type AcpDialect, plainReader } from "@intentic/acp-events/dialects";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentRequest, ContainerCredential, TurnPolicy, TurnSpec } from "../../agent/providers/agent-request.js";
import { fakeAcpAgentApp } from "./__fixtures__/fake-acp-agent.js";
import { fakeAcpConnection } from "./__fixtures__/fake-acp-connection.js";
import { type AcpTurnOptions, createAcpAgent } from "./acp-agent.js";
import type { AcpTimeouts } from "./acp-prompt.js";
import type { AcpConnection } from "./acp-connection.js";
import type { AcpLaunch, AcpSessionMeta } from "./acp-spawn.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import { FOREGROUND_COMMAND_MAX_MS } from "../decorators/turn-watchdog.js";
import { createTurnRelay } from "../daemon-tools/turn-relay.js";
import { PROXY_BEARER_ENV, PROXY_URL_ENV } from "./acp-mcp-proxy.js";

// The adapter under test is the real one; only the connection is the in-process fixture (no spawn).

// Where a turn here parks its cards: one fleet's actors.
const cards = parkedCards(memoryFleet().conversations);
type Reply = Parameters<typeof cards.resolve>[0];

const TIMEOUTS: AcpTimeouts = { inactivityMs: 60_000, maxTurnMs: 60_000 };

const request = (prompt: string, spec: Partial<TurnSpec> = {}, policy: TurnPolicy = {}): AgentRequest<ContainerCredential> => ({
    execution: unstubbed("execution", {}),
    spec: { prompt, cwd: WORKSPACE_ROOT, ...spec },
    policy,
    tools: {},
    credential: { kind: "container" },
    hooks: { cards },
    signal: new AbortController().signal,
});

// A turn whose owner's rules hold a command for a person: the policy the planner gives an ACP agent's turn, and a judge
// that asks.
const heldRequest = (prompt: string, policy: TurnPolicy = {}): AgentRequest<ContainerCredential> => ({
    ...request(prompt, {}, { judging: "on", rulebook: "approval", ...policy }),
    hooks: { cards, judge: async () => ({ decision: "ask", sentence: "Rewrites the shared history of main." }) },
});

// Drives one turn to its end and collects its frames, answering each card as `answer` says.
const run = async (
    connection: AcpConnection,
    turn: AgentRequest<ContainerCredential>,
    how: { readonly timeouts?: Partial<AcpTimeouts>; readonly options?: AcpTurnOptions; readonly launch?: Partial<AcpLaunch>; readonly answer?: (event: AgentEvent) => Reply | undefined } = {},
): Promise<AgentEvent[]> => {
    const agent = createAcpAgent({ acquire: async () => connection, resumes: async () => false, drop: () => {} }, { ...TIMEOUTS, ...how.timeouts });
    const events: AgentEvent[] = [];
    for await (const event of agent("fake", { argv: ["fake", "acp"], env: {}, ...how.launch }, turn, how.options)) {
        events.push(event);
        const reply = how.answer?.(event);
        if (reply !== undefined) {
            setTimeout(() => cards.resolve(reply), 0);
        }
    }
    // However a turn went, it ends on `done`, once.
    expect(events.map((event) => event.kind).indexOf("done")).toBe(events.length - 1);
    return events;
};

const fake = (options: Parameters<typeof fakeAcpAgentApp>[0] = {}, capabilities?: Parameters<typeof fakeAcpConnection>[1]) =>
    fakeAcpConnection(fakeAcpAgentApp(options), capabilities);

const permit =
    (decision: "once" | "always" | "deny") =>
    (event: AgentEvent): Reply | undefined =>
        event.kind === "permission" ? { kind: "permission", requestId: event.requestId, decision } : undefined;

// What the agent said back, joined: the fixture answers a posture probe in one delta.
const said = (events: readonly AgentEvent[]): string => events.flatMap((event) => (event.kind === "delta" ? [event.text] : [])).join("");
const errorOf = (events: readonly AgentEvent[]) => events.find((event) => event.kind === "error");

describe("the turn's model", () => {
    test.each([
        ["named as offered", ["swe", "opus"], "opus", "opus"],
        // Qwen Code qualifies each id with its route, so a spawn naming the bare id means that one.
        ["named without the route the agent qualifies it with", ["qwen4-max-preview(anthropic)", "qwen4-max(anthropic)"], "qwen4-max", "qwen4-max(anthropic)"],
        ["not named, the agent's own pick stands unannounced", ["swe", "opus"], undefined, undefined],
    ])("%s", async (_title, models, model, runs) => {
        const events = await run(fake({ models }), request("hello"), { options: { model } });
        expect(events.filter((event) => event.kind === "init")).toEqual(runs === undefined ? [] : [{ kind: "init", model: runs }]);
        expect(said(events)).toBe(runs === undefined ? "Hi there" : `Hi there from ${runs}`);
    });

    test.each([
        ["one the account does not offer", ["swe", "opus"], "gpt"],
        ["one two routes offer", ["qwen4-max(anthropic)", "qwen4-max(openai)"], "qwen4-max"],
    ])("%s refuses the turn before anything is sent", async (_title, models, model) => {
        const events = await run(fake({ models }), request("hello"), { options: { model } });
        expect(errorOf(events)).toMatchObject({ code: "model-unavailable" });
        expect(said(events)).toBe("");
    });
});

// The model calls of a prompt that failed or was given up on were paid for as much as a finished one's.
test.each([
    ["ends", "meter hello"],
    ["fails", "meter explode"],
    ["is given up on", "meter deaf"],
])("a prompt that %s says once what its model calls used", async (_title, prompt) => {
    const events = await run(fake(), request(prompt), { timeouts: prompt.includes("deaf") ? { inactivityMs: 50 } : {} });
    expect(events.filter((event) => event.kind === "usage")).toEqual([{ kind: "usage", inputTokens: 100, outputTokens: 100, cacheReadTokens: 700, cacheCreationTokens: 200 }]);
});

test.each([
    ["refuse this", "The agent refused this request."],
    ["explode now", "the agent exploded"],
])("a prompt the agent gives up on (%s) says why", async (prompt, message) => {
    expect(errorOf(await run(fake(), request(prompt)))).toEqual({ kind: "error", message });
});

// 2026-12-27, summer-38wr: Grok Build's spent plan reached the chat as "Internal error", its reason dropped, so nothing
// read it as an allowance that reopens.
test.each([
    ["Grok Build's data.message", "Internal error", { message: "API error (status 402 Payment Required): Grok Build usage balance exhausted", http_status: 402 }, "API error (status 402 Payment Required): Grok Build usage balance exhausted"],
    ["the TypeScript SDK's data.details", "Internal error", { details: "the agent exploded" }, "the agent exploded"],
    ["the Rust SDK's bare data", "Internal error", "connection reset by peer", "connection reset by peer"],
    ["no reason anywhere", "Internal error", { http_status: 500 }, "Internal error"],
    ["a message that says it already", "Replay failed", { message: "ERR_17" }, "Replay failed"],
])("a refused prompt is said in the agent's own reason: %s", async (_title, message, data, says) => {
    const events = await run(fake({ failure: { method: "prompt", code: -32603, message, data } }), request("hello"));
    expect(errorOf(events)).toEqual({ kind: "error", message: says });
});

describe("an agent that stops answering", () => {
    test("a stalled turn gives up its own session, and the process ends only when no other conversation's turn is on it", async () => {
        const connection = fake();
        const stop = new AbortController();
        const other = run(connection, { ...request("stall until stopped"), signal: stop.signal });

        const stalled = await run(connection, request("stall forever"), { timeouts: { inactivityMs: 50 } });
        expect(errorOf(stalled)).toMatchObject({ message: expect.stringContaining("timed out") });
        expect(connection.alive()).toBe(true);
        stop.abort();
        await other;

        await run(connection, request("stall forever"), { timeouts: { inactivityMs: 50 } });
        expect(connection.alive()).toBe(false);
    });

    // A connection whose agent never answers one method; every other request goes through.
    const deafTo = (method: string, base: AcpConnection): AcpConnection => {
        // SAFETY: the stand-in forwards every method's own params untouched, so the SDK's per-method typing still holds.
        const deaf = (async (asked: string, params: unknown) =>
            asked === method ? new Promise(() => {}) : base.agent.request(asked as never, params as never)) as typeof base.agent.request;
        // SAFETY: a prototype copy of the agent with only `request` replaced is still that agent's shape.
        return { ...base, agent: Object.assign(Object.create(base.agent) as typeof base.agent, { request: deaf }) };
    };

    // 2026-11-17: a Devin helper stopped at its 20s deadline ran to the 30-minute turn cap, since session/cancel is only
    // a notice and the phase waited for a prompt the agent never settled. 2026-11-24: setup ran before the watchdog, so
    // a Stop did not end a hung session/new either. Both turns would hang here past the test's own limit.
    test.each([
        ["the prompt", fake()],
        ["session/new", deafTo(methods.agent.session.new, fake())],
    ])("a stop it never answers on %s ends the turn with no timeout said", async (_title, connection) => {
        const stop = new AbortController();
        setTimeout(() => stop.abort(), 20);
        const events = await run(connection, { ...request("deaf to a stop"), signal: stop.signal }, { timeouts: { abortGraceMs: 50 } });
        expect(errorOf(events)).toBeUndefined();
    });

    test("a setup step it never answers ends the turn at that step's deadline, naming it, and gives up the session", async () => {
        const opening = await run(deafTo(methods.agent.session.new, fake()), request("hello"), { timeouts: { sessionOpenMs: 50 } });
        expect(errorOf(opening)).toMatchObject({ message: expect.stringContaining("session/new") });

        const base = fake({ modes: DEVIN_MODES });
        const switching = await run(deafTo(methods.agent.session.setMode, base), request("hello", {}, { permissionMode: "plan" }), { timeouts: { optionWriteMs: 50 } });
        expect(errorOf(switching)).toMatchObject({ message: expect.stringContaining("session/set_mode") });
        expect(said(switching)).toBe("");
        expect(base.alive()).toBe(false);
    });
});

// A silent build in the agent's own process is the agent working: at the plain silence limit the turn ended as an outage,
// which the daemon re-runs, and the command with it.
describe("a tool call the agent runs without a word", () => {
    test("is waited on past the silence limit, which is back once the call is over", async () => {
        const timeouts = { inactivityMs: 100 };
        const finished = await run(fake(), request("quiet-tool"), { timeouts });
        expect(errorOf(finished)).toBeUndefined();
        expect(said(finished)).toBe("Hi there");
        expect(errorOf(await run(fake(), request("quiet-tool then stall"), { timeouts }))).toMatchObject({ code: "provider-outage" });
    });

    test("no longer counts once the prompt has answered, whatever else holds the turn open", async () => {
        const waiting: AcpDialect = { id: "waiting", writtenAgainst: "this test", reader: () => ({ ...plainReader(), holding: () => true }) };
        const connection = fakeAcpConnection(fakeAcpAgentApp(), { loadSession: false }, waiting);
        const events = await run(connection, request("quiet-tool unclosed"), { timeouts: { inactivityMs: 100 } });
        expect(said(events)).toBe("Hi there");
        expect(errorOf(events)).toMatchObject({ code: "provider-outage" });
    });

    test.each([
        ["the longer limit", 60 * 60_000, FOREGROUND_COMMAND_MAX_MS + 100, "provider-outage"],
        ["the turn's cap, which goes on counting", 5 * 60_000, 5 * 60_000, "turn-cap"],
    ])("that never ends is given up on at %s", async (_title, maxTurnMs, ms, code) => {
        jest.useFakeTimers();
        try {
            let events: AgentEvent[] | undefined;
            void run(fake(), request("quiet-tool unclosed stall"), { timeouts: { inactivityMs: 100, maxTurnMs } }).then((ended) => (events = ended));
            await advanceTimersByTimeAsync(ms - 50);
            expect(events).toBeUndefined();
            await advanceTimersByTimeAsync(100);
            expect(errorOf(events ?? [])).toMatchObject({ code });
        } finally {
            jest.useRealTimers();
        }
    });
});

// session-not-found makes the client drop the id for good, so only an agent that says the session is gone earns it.
describe("reopening a chat's session", () => {
    const devinData = { "cognition.ai/errorKind": "session_not_found", "cognition.ai/retryable": false };
    test.each([
        ["an agent that cannot load sessions", undefined, false],
        ["resource-not-found", { code: -32002, message: "Session missing" }, true],
        ["Devin's own session_not_found, tagged in data", { code: -32016, message: "Session not found", data: devinData }, true],
    ])("%s starts the next send fresh", async (_title, failure, loadSession) => {
        const connection = fake(failure === undefined ? {} : { failure: { method: "load", ...failure } }, { loadSession });
        expect(errorOf(await run(connection, request("hello", { sessionId: "stale-id" })))).toMatchObject({ code: "session-not-found" });
    });

    test("any other failure keeps the session, in the agent's own words", async () => {
        const connection = fake({ failure: { method: "load", code: -32603, message: "Replay failed" } }, { loadSession: true });
        expect(await run(connection, request("hello", { sessionId: "live-id" }))).toEqual([{ kind: "error", message: "Replay failed" }, { kind: "done" }]);
    });
});

test.each(["load", "new", "prompt"] as const)("auth_required on session/%s is a coded sign-in failure that keeps the session", async (method) => {
    const connection = fake({ failure: { method, code: -32000, message: "Sign in to the agent" } }, { loadSession: true });
    const events = await run(connection, request("hello", method === "load" ? { sessionId: "live-id" } : {}));
    expect(events.filter((event) => event.kind !== "session")).toEqual([
        { kind: "error", code: "acp-auth-required", message: "Sign in to the agent" },
        { kind: "done" },
    ]);
});

// Devin's CLI's modes as it advertises them (its `accept-edits` is the session's own default).
const DEVIN_MODES = [
    { id: "accept-edits", name: "Code" },
    { id: "ask", name: "Ask" },
    { id: "plan", name: "Plan" },
    { id: "bypass", name: "Bypass Permissions" },
];

describe("who answers what the agent asks", () => {
    // The asks an agent in its bypass mode would stop sending are what the rulebook reads.
    test("a run-without-asking turn keeps the agent in its own mode, so its asks still reach the rulebook", async () => {
        expect(said(await run(fake({ modes: DEVIN_MODES }), request("which-mode")))).toBe("mode:accept-edits");
    });

    test("planning runs in the agent's plan mode, holds its answer for the daemon's plan card, then executes on a yes", async () => {
        const events = await run(fake({ modes: DEVIN_MODES }), request("which-mode", {}, { permissionMode: "plan" }), {
            answer: (event) => (event.kind === "plan" ? { kind: "plan", requestId: event.requestId, approve: true } : undefined),
        });
        expect(events.find((event) => event.kind === "plan")).toMatchObject({ text: "mode:plan" });
        expect(said(events)).toBe("executed");
    });

    test.each([
        ["deny", "permission:deny"],
        ["once", "permission:allow"],
    ] as const)("a turn in default mode puts each call to a person, whose %s reaches the agent", async (decision, reply) => {
        const events = await run(fake(), request("ask-permission", {}, { permissionMode: "default" }), { answer: permit(decision) });
        expect(events.find((event) => event.kind === "permission")).toMatchObject({ toolName: "Bash" });
        expect(said(events)).toBe(reply);
    });

    // A call the rulebook already put to a person, whether the turn asks them about every call too or the agent then runs
    // the command it asked about.
    test.each([
        ["in default mode", heldRequest("ask-to-force-push", { permissionMode: "default" }), "permission:allow"],
        ["when its command runs", heldRequest("ask-then-run"), "terminal:term-1"],
    ])("a held call is asked about once %s", async (_title, turn, reply) => {
        const events = await run(fake(), turn, { answer: permit("once") });
        expect(events.filter((event) => event.kind === "permission")).toHaveLength(1);
        expect(said(events)).toBe(reply);
    });

    // 2026-12-29: the yes to a command asked about in one folder let the same text run in another.
    test("a command asked about in one folder and run in another is asked about there too", async () => {
        const events = await run(fake(), heldRequest("ask-then-run elsewhere"), { answer: permit("once") });
        expect(events.flatMap((event) => (event.kind === "permission" ? [event.program?.cwd] : []))).toEqual([WORKSPACE_ROOT, "/srv/elsewhere"]);
        expect(said(events)).toBe("terminal:term-1");
    });

    // 2026-12-29: it was the agent's own always, so its later commands never came back for the owner's rules to read.
    test("a person's don't ask again is the conversation's, for that command in that folder, and the agent keeps asking", async () => {
        const kept: string[] = [];
        const turn = request("ask-each-time", {}, { permissionMode: "default" });
        const toolGrants = { allowed: async (what: string) => kept.includes(what), allow: async (what: string) => void kept.push(what) };
        const events = await run(fake(), { ...turn, hooks: { ...turn.hooks, toolGrants } }, { answer: permit("always") });
        expect(said(events)).toBe("allow,allow,allow");
        expect(events.flatMap((event) => (event.kind === "permission" ? [event.alwaysLabel] : []))).toEqual([
            "Don't ask again for this exact command in /srv/a",
            "Don't ask again for this exact command in /srv/b",
        ]);
        expect(kept).toEqual(['"git status" in /srv/a', '"git status" in /srv/b']);
    });

    test("a held command the daemon would run for the agent is put to a person, and their no refuses the terminal", async () => {
        const events = await run(fake(), heldRequest("run-terminal"), { answer: permit("deny") });
        expect(events.find((event) => event.kind === "permission")).toMatchObject({ program: { text: "git push --force origin main" } });
        expect(said(events)).toBe("terminal:refused");
    });

    // The agent waits on the daemon while a card is open, not the other way round.
    test("an open card holds the watchdog past the silence limit", async () => {
        const connection = fake();
        const events = await run(connection, heldRequest("ask-to-force-push"), {
            timeouts: { inactivityMs: 100 },
            answer: (event) => {
                if (event.kind === "permission") {
                    setTimeout(() => cards.resolve({ kind: "permission", requestId: event.requestId, decision: "once" }), 300);
                }
                return undefined;
            },
        });
        expect(events.map((event) => event.kind)).toEqual(["session", "permission", "resolved", "delta", "done"]);
        expect(connection.alive()).toBe(true);
    });

    // An agent can end its turn with an ask unanswered (its process died, or it moved on): the card must not stay open.
    test("an ask the agent left unanswered is refused when its turn ends", async () => {
        const answered = Promise.withResolvers<string>();
        await run(fake({ answered: answered.resolve }), heldRequest("ask-and-leave"));
        expect(await answered.promise).toBe("deny");
    });

    test("a form parks on a question card, and the picks go back as the values its schema named", async () => {
        const events = await run(fake(), request("ask-form"), {
            answer: (event) =>
                event.kind === "question"
                    ? {
                          kind: "question",
                          requestId: event.requestId,
                          answers: Object.fromEntries(event.questions.map((question, index) => [question.question, [index === 0 ? "Production" : "Yes"]])),
                      }
                    : undefined,
        });
        expect(said(events)).toBe(`form:${JSON.stringify({ action: "accept", content: { target: "prod", notify: true } })}`);
    });
});

test("the turn's effort sets the agent's reasoning depth", async () => {
    expect(said(await run(fake({ thoughts: ["low", "medium", "high"] }), request("which-thought", { effort: "xhigh" })))).toBe("thought:high");
});

// The turn's door mounts (the daemon's own servers among them) as the agent is handed them at session/new.
test.each([
    ["over http, with the turn's bearer, where the agent takes it", { mcpCapabilities: { http: true } }, { type: "http", headers: [{ name: "Authorization", value: "Bearer lease" }] }],
    [
        "as stdio servers through the daemon's proxy elsewhere, the bearer never in argv",
        {},
        {
            command: process.execPath,
            args: [expect.stringMatching(/mcp-proxy\.mjs$/)],
            env: [
                { name: PROXY_URL_ENV, value: "http://door/mcp/ui" },
                { name: PROXY_BEARER_ENV, value: "lease" },
            ],
        },
    ],
])("the door's mounts are offered %s", async (_title, capabilities, server) => {
    const connection = fake({}, capabilities);
    const asked = jest.spyOn(connection.agent, "request");
    await run(connection, { ...request("hello"), tools: { remote: [{ name: "ui", url: "http://door/mcp/ui", token: "lease" }] } });
    // SAFETY: session/new's params are a NewSessionRequest, whose mcpServers the adapter built.
    const servers: McpServer[] | undefined = (asked.mock.calls.find(([method]) => method === "session/new")?.[1] as NewSessionRequest | undefined)?.mcpServers;
    expect(servers).toEqual([expect.objectContaining({ name: "ui", ...server })]);
});

test("a frame a daemon tool raised reaches the turn's stream, and the turn's gate is detached with it", async () => {
    const relay = createTurnRelay();
    relay.push({ kind: "agent_notice", level: "info", text: "from a door tool" });
    const events = await run(fake(), { ...request("hello"), hooks: { cards, relay } });
    expect(events).toContainEqual({ kind: "agent_notice", level: "info", text: "from a door tool" });
    expect(relay.guard()).toBeUndefined();
});

// Grok Build reads its per-session switches off session/new's `_meta`.
test("a launch's session meta rides session/new", async () => {
    const seen: (AcpSessionMeta | undefined)[] = [];
    await run(fake({ sessionMeta: (meta) => seen.push(meta) }), request("hello"), { launch: { sessionMeta: { askUserQuestion: false } } });
    expect(seen).toEqual([{ askUserQuestion: false }]);
});

// A helper's question (agent-request.ts `policy.sealed`): the prompt is everything the model reads, so nothing it asks
// for is granted, and nobody is asked.
describe("a sealed request asks once, with nothing the agent can run", () => {
    const sealed = (prompt: string, systemPrompt?: string) => request(prompt, systemPrompt === undefined ? {} : { systemPrompt }, { sealed: true });

    test("it runs in the agent's plan mode, its system prompt in front of its words, its answer streamed", async () => {
        const events = await run(fake({ modes: DEVIN_MODES }), sealed("hello", "which-mode"));
        expect(said(events)).toBe("mode:plan");
    });

    test.each([
        ["ask-permission", "permission:deny"],
        ["run-terminal", "terminal:refused"],
        ["ask-form", `form:${JSON.stringify({ action: "decline" })}`],
    ])("%s is refused without a card", async (prompt, reply) => {
        const events = await run(fake(), sealed(prompt));
        expect(events.map((event) => event.kind)).toEqual(["session", "delta", "done"]);
        expect(said(events)).toBe(reply);
    });

    // Devin's CLI re-scans every live session's skills each 15 s, so a helper's session left open costs its process CPU
    // for as long as it lives; on 2026-11-24 one process held 25 of them, and its idle reap never came.
    test.each([
        ["delete", { delete: {}, close: {} }],
        ["close", { close: {} }],
    ] as const)("its session ends with its answer, by %s, where a conversation's own is kept", async (how, sessionCapabilities) => {
        const ended = Promise.withResolvers<string>();
        const connection = fake({ ended: (sessionId, by) => ended.resolve(`${by}:${sessionId}`) }, { sessionCapabilities });
        await run(connection, request("hello"));
        expect([...connection.sessions]).toEqual(["fake-1"]);
        await run(connection, sealed("hello"));
        expect(await ended.promise).toBe(`${how}:fake-2`);
        expect([...connection.sessions]).toEqual(["fake-1"]);
    });
});
