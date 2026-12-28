import { getEventListeners } from "node:events";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AllowanceGroup } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../composition.js";
import { collect } from "../../harness/route-client.testing.js";
import { MAIN_TREE_OPENING_PREAMBLE } from "../../harness/route-fakes.testing.js";
import { codexConnectedProxy, recordingTurnStores, services, withTranslator } from "../../harness/route-services.testing.js";
import type { ConversationEvent } from "../../conversations/actor/conversation-decide.js";
import { notedFleet } from "../../conversations/registry/agents-registry.testing.js";
import { type Internet, provideInternet } from "../../system/listeners/internet.js";
import { providerOutage, recordProviderSuccess } from "../../usage/serviceability/provider-health.js";
import type { ConversationTurn } from "../../seams/turn-starter.js";
import type { AgentRequest } from "../providers/agent-request.js";
import { streamAgent } from "./stream-agent.js";

// streamAgent's wiring with a scripted runtime: frames, settled stores, the recorded hold; the matrix is classify-failure.test.ts.

// The resume bookkeeping is what the turn tells its conversation, noted as it is sent (`turnServices`).
const resumes = [] as { readonly conversationId: string; readonly event: ConversationEvent }[];
// The events that are resume bookkeeping, among everything else a turn tells its conversation.
const RESUME_EVENTS: ReadonlySet<string> = new Set(["resume-superseded", "turn-got-somewhere", "turn-held"]);

afterEach(() => {
    resumes.length = 0;
    // The outage breaker is one clock per provider for the whole process.
    recordProviderSuccess("claude");
    recordProviderSuccess("codex");
});

// A turn's services with every write recorded; the repo sync answers current so no advisory depends on the machine.
const turnServices = (
    agent: (request: AgentRequest) => AsyncGenerator<AgentEvent>,
    extra: Parameters<typeof services>[0] = {},
): { readonly services: Services; readonly writes: ReturnType<typeof recordingTurnStores>["writes"] } => {
    const recorded = recordingTurnStores();
    return {
        services: services({
            ...recorded.overrides,
            git: { sync: async () => ({ status: "current" }) },
            // These frames are independent of the test host's workspace layout.
            sandboxSettings: { get: async () => SandboxSettingsSchema.parse({ workspaceMap: false }) },
            agent,
            ...notedFleet((conversationId, event) => {
                if (RESUME_EVENTS.has(event.kind)) {
                    resumes.push({ conversationId, event });
                }
            }),
            ...extra,
        }),
        writes: recorded.writes,
    };
};

const scripted = (frames: readonly AgentEvent[]) =>
    async function* (): AsyncGenerator<AgentEvent> {
        yield* frames;
    };

const edit: AgentEvent = {
    kind: "tool_call",
    id: "call-edit",
    name: "Edit",
    category: "edit",
    status: "completed",
    locations: [{ path: "/work/src/parser.ts" }],
};
const check: AgentEvent = {
    kind: "tool_call",
    id: "call-test",
    name: "Bash",
    category: "execute",
    status: "in_progress",
    target: "pnpm test src/parser.test.ts",
};
const checked: AgentEvent = {
    kind: "tool_call_update",
    id: "call-test",
    status: "completed",
    content: [{ type: "text", text: "2 passed\n--- [exit 0, 3s]" }],
};
const groups: AllowanceGroup[] = allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 42, resetsAt: 1_900_000_000 }]);


// The error frame a turn ended on, what it held for a resume, and every store it wrote.
const failedTurn = async (frames: readonly AgentEvent[], input: ConversationTurn, extra: Parameters<typeof turnServices>[1] = {}) => {
    resumes.length = 0;
    const { services: s, writes } = turnServices(scripted(frames), extra);
    const heard = await collect(streamAgent(s, input, undefined));
    expect(heard.at(-1)).toStrictEqual({ kind: "done" });
    const held = resumes.flatMap(({ event }) => (event.kind === "turn-held" ? [event.held] : []));
    return { error: heard.find((frame) => frame.kind === "error"), held, writes };
};

test("a card the sandbox answered by itself says so in the turn's own frames, and one that waits for a person does not", async () => {
    const card = (requestId: string) => ({ kind: "permission", requestId, toolName: "Bash" }) as const;
    const { services: s } = turnServices(scripted([card("alone"), card("waits"), { kind: "done" }]));
    Object.assign(s, { cards: { ...s.cards, waitsOnPerson: async (requestId: string) => requestId === "waits" } });
    const heard = await collect(streamAgent(s, { prompt: "go", conversationId: "frames-cards" }, undefined));
    expect(heard.filter((frame) => frame.kind === "permission")).toEqual([{ ...card("alone"), answeredAlone: true }, card("waits")]);
});

test("a clean turn streams every frame once, stamps the ones that name an account, and settles into every store", async () => {
    const input: ConversationTurn = { prompt: "ship the parser", conversationId: "frames-clean", actor: "ada@example.com" };
    const unstamped: readonly AgentEvent[] = [
        edit,
        check,
        checked,
        { kind: "plan", requestId: "plan-1", text: "1. fix it" },
        { kind: "compact", trigger: "auto", preTokens: 180_000, postTokens: 40_000 },
    ];
    const stamped: readonly AgentEvent[] = [
        { kind: "usage", costUsd: 0.25, inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, numTurns: 1, durationMs: 1_000 },
        { kind: "rate_limit_info", status: "allowed", resetsAt: 1_900_000_000 },
        { kind: "allowance_usage", groups: [...groups] },
        // A steer is a second SDK turn inside the same one: its usage is summed, not the last frame's.
        { kind: "usage", costUsd: 0.5, inputTokens: 50, outputTokens: 10, numTurns: 1, durationMs: 500 },
    ];
    const { services: s, writes } = turnServices(
        scripted([
            { kind: "session", sessionId: "s-clean" },
            { kind: "delta", text: "Looking." },
            ...unstamped,
            ...stamped,
            { kind: "context_usage", tokens: 1_200, contextWindow: 200_000, cachedAt: 1_700_000_000_000 },
            { kind: "delta", text: "Done." },
            { kind: "done" },
        ]),
    );

    const frames = await collect(streamAgent(s, input, undefined));

    const stamp = { account: "default", actor: "ada@example.com" };
    expect(frames).toStrictEqual([
        MAIN_TREE_OPENING_PREAMBLE,
        { kind: "session", sessionId: "s-clean", ...stamp, provider: "claude" },
        { kind: "delta", text: "Looking." },
        { kind: "text_end" },
        ...unstamped,
        ...stamped.map((frame) => ({ ...frame, ...stamp })),
        // A Claude subscription's own cache rule finishes the frame the stream could only half-fill.
        { kind: "context_usage", tokens: 1_200, contextWindow: 200_000, cachedAt: 1_700_000_000_000, cacheTtlMs: 3_600_000 },
        { kind: "delta", text: "Done." },
        { kind: "done" },
    ] as AgentEvent[]);
    await waitFor(() => expect(writes.headroomRecords).toMatchObject([{ provider: "claude", account: "default", usage: { groups } }]), SETTLES);

    expect(writes.activity.map(({ type }) => type)).toStrictEqual(["turn.started", "turn.plan", "turn.completed"]);
    const billed = { costUsd: 0.75, inputTokens: 150, outputTokens: 30, cacheReadTokens: 5, durationMs: 1_500 };
    expect(writes.usage).toMatchObject([
        { ...stamp, ...billed, provider: "claude", outcome: "ok", conversationId: "frames-clean", sessionId: "s-clean", turns: 2, verification: "verified", filesEdited: 1 },
    ]);
    // The ledger row joins the turn's activity.
    expect(new Set([...writes.activity, ...writes.usage].map(({ turnId }) => turnId)).size).toBe(1);
    // The first answer settles what this account last refused before the turn opened, the provider's mark and the seat's.
    expect(writes.refusalsCleared).toStrictEqual([{ provider: "claude", account: "default", askedAt: expect.any(Number) }]);
    expect(writes.seatsCleared).toStrictEqual(["default"]);
    expect(writes.providerRefusals).toStrictEqual([]);
    expect(writes.snapshots).toStrictEqual([{ trigger: "user" }, { trigger: "turn", label: "ship the parser" }]);
    expect(resumes.map(({ event }) => event.kind)).toStrictEqual(["resume-superseded", "turn-got-somewhere"]);
    expect(s.agents.entry("frames-clean")?.proof).toMatchObject({ verification: "verified", check: "pnpm test src/parser.test.ts" });
    expect(s.conversations.running("frames-clean")).toBe(false);
});

test("a spent allowance naming its reset is held whole, filed as a limit, re-measured, and billed nothing", async () => {
    const input: ConversationTurn = { prompt: "carry on", conversationId: "frames-limit", actor: "ada@example.com", model: "opus" };
    const { error, held, writes } = await failedTurn(
        [
            { kind: "session", sessionId: "s-limit" },
            { kind: "rate_limit_info", status: "rejected", resetsAt: 1_900_000_000 },
            { kind: "error", code: "rate_limit", message: "Claude usage limit reached." },
            { kind: "done" },
        ],
        input,
    );
    // The account that served the turn rides on its failure, so no window guesses where the pool is spent.
    expect(error).toMatchObject({ code: "rate_limit", message: "Claude usage limit reached.", account: "default", resetsAt: 1_900_000_000, autoResume: "available", held: { ran: false } });
    expect(held).toMatchObject([{ input, reason: "limit", sessionId: "s-limit", ran: false, reopensAt: 1_900_000_000 }]);
    expect(writes.providerRefusals).toMatchObject([
        { provider: "claude", refusal: { kind: "limit", account: "default", model: "opus", resetsAt: 1_900_000_000 } },
    ]);
    expect(writes.headroomRefreshes).toStrictEqual([{ scope: { providers: ["claude"], account: "default" }, maxAgeMs: 0 }]);
    expect(writes.usage).toMatchObject([{ outcome: "error", errorCode: "rate_limit", turns: 0, costUsd: 0 }]);
    expect(writes.usage[0]).not.toHaveProperty("verification");
});

test("an outage goes out with the breaker's retry, and remembers the session for the resume", async () => {
    const input: ConversationTurn = { prompt: "keep going", conversationId: "frames-outage" };
    const { error, held, writes } = await failedTurn(
        [{ kind: "session", sessionId: "s-outage" }, { kind: "error", code: "provider-outage", message: "Anthropic is overloaded." }, { kind: "done" }],
        input,
    );
    expect(error).toMatchObject({ code: "provider-outage", autoResume: "available", outage: { retryAt: expect.any(Number) }, retries: { made: 0 } });
    expect(held).toMatchObject([{ input, reason: "outage", sessionId: "s-outage", ran: false }]);
    expect(writes.providerRefusals).toStrictEqual([]);
});

/* WHAT A TURN ENDS ON WHEN THE INTERNET WENT (2026-12-28). Each runtime words it its own way, and the Pi and ACP ones code
   nothing; a provider that answered, and a model on the owner's own hardware, are the provider's whatever the line does. */
describe("a turn that failed while the sandbox has no internet connection", () => {
    let asked = 0;
    let undo = (): void => {};
    const connection = (is: Internet): void => {
        asked = 0;
        undo = provideInternet({
            ask: async () => {
                asked += 1;
                return is;
            },
            linkUpSince: () => undefined,
        });
    };
    afterEach(() => undo());
    const ending = (error: Omit<Extract<AgentEvent, { kind: "error" }>, "kind">): AgentEvent[] => [
        { kind: "session", sessionId: "s-offline" },
        { kind: "error", ...error },
        { kind: "done" },
    ];
    const retrying = { sandboxSettings: { get: async () => SandboxSettingsSchema.parse({ workspaceMap: false, turnBreaks: { outage: "retry" } }) } };

    test.each([
        ["a gateway that could not reach the provider", { code: "provider-outage", message: "API Error: 502 upstream unreachable" }],
        ["a runtime that codes nothing", { message: "Connection error." }],
    ] as const)("%s waits for the connection, with nothing held against the provider", async (_, error) => {
        connection("gone");
        const input: ConversationTurn = { prompt: "keep going", conversationId: "frames-offline" };
        const { error: frame, held } = await failedTurn(ending(error), input, retrying);
        expect(frame).toEqual({
            kind: "error",
            code: "provider-outage",
            message: "The sandbox lost its internet connection.",
            own: true,
            offline: true,
            autoResume: "scheduled",
            account: "default",
        });
        expect(held).toMatchObject([{ reason: "outage", offline: true, sessionId: "s-offline" }]);
        expect(providerOutage("claude")).toBeUndefined();
    });

    test("is offered for a press where the conversation waits for one", async () => {
        connection("gone");
        const { error } = await failedTurn(ending({ code: "provider-outage", message: "Overloaded." }), { prompt: "go", conversationId: "frames-offline-wait" });
        expect(error).toMatchObject({ offline: true, autoResume: "available" });
    });

    test.each(["online", "unclear"] as const)("is the provider's failure as before while the connection reads %s", async (is) => {
        connection(is);
        const { error, held } = await failedTurn(ending({ code: "provider-outage", message: "Overloaded." }), { prompt: "go", conversationId: "frames-online" }, retrying);
        expect(error).toMatchObject({ code: "provider-outage", message: "Overloaded.", outage: { retryAt: expect.any(Number) } });
        expect(error).not.toHaveProperty("offline");
        expect(held[0]).not.toHaveProperty("offline");
        expect(providerOutage("claude")?.attempt).toBe(0);
    });

    test.each([
        ["a provider that throttled it", { code: "provider-outage", throttle: true, message: "Too many requests" }],
        ["a refused model", { code: "model-unavailable", message: "No such model" }],
        ["a runtime killed under it", { message: "Claude Code process terminated by signal SIGKILL" }],
    ] as const)("asks nobody about %s", async (_, error) => {
        connection("gone");
        const { error: frame } = await failedTurn(ending(error), { prompt: "go", conversationId: "frames-answered" }, retrying);
        expect(asked).toBe(0);
        expect(frame).not.toHaveProperty("offline");
    });
});

const refusedToken = (...before: AgentEvent[]): AgentEvent[] => [
    { kind: "session", sessionId: "s-token" },
    ...before,
    { kind: "error", code: "claude-token-refused", message: "401 invalid bearer token" },
    { kind: "done" },
];

test("a refused credential is promised a re-mint and held for it", async () => {
    const input: ConversationTurn = { prompt: "go", conversationId: "frames-token" };
    const { error, held, writes } = await failedTurn(refusedToken(), input);
    expect(error).toMatchObject({ code: "claude-token-refused", account: "default", autoResume: "scheduled" });
    expect(held).toMatchObject([{ input, reason: "auth", ran: false, remint: { account: "default", refusedToken: "tok-xyz" } }]);
    expect(writes.providerRefusals).toMatchObject([{ provider: "claude", refusal: { kind: "auth", account: "default" } }]);
});

// 2026-11-24, ferret-c2eb: the re-mint's re-run worked for 8 hours, then the sandbox's next rotation refused its token.
test("a re-mint's own re-run is held for another only where it was refused after it ran", async () => {
    const input: ConversationTurn = { prompt: "go", conversationId: "frames-token-again", resume: "auth" };
    const atOnce = await failedTurn(refusedToken(), input);
    expect(atOnce.error).not.toHaveProperty("autoResume");
    expect(atOnce.held).toStrictEqual([]);
    const later = await failedTurn(refusedToken({ kind: "delta", text: "hours of work" }), input);
    expect(later.error).toMatchObject({ autoResume: "scheduled" });
    expect(later.held).toMatchObject([{ reason: "auth", ran: true, remint: { account: "default" } }]);
});

// What becomes of the turn is its parent's to say (settle/runner-failure.ts): a runner that booked it too ran it twice.
test("a runner relays what went wrong in the words it was met in, and holds and promises nothing", async () => {
    const parent = { runnerParent: { current: { resolve: async () => ({ ok: true as const, credentials: { oauthToken: "lent", account: "home" } }) } } };
    const met = async (failure: AgentEvent) => {
        const { error, held } = await failedTurn([{ kind: "session", sessionId: "s-there" }, { kind: "delta", text: "working" }, failure, { kind: "done" }], { prompt: "go", conversationId: "frames-runner" }, parent);
        expect(held).toStrictEqual([]);
        expect(error).not.toMatchObject({ autoResume: "scheduled" });
        return error;
    };
    expect(await met({ kind: "error", code: "rate_limit", message: "Claude usage limit reached." })).toMatchObject({ code: "rate_limit", message: "Claude usage limit reached.", account: "home", held: { ran: true } });
    // Here a fresh session would be promised in the message; the parent adds that clause once it has booked one.
    expect(await met({ kind: "error", code: "context-overflow", message: "Prompt is too long." })).toMatchObject({ code: "context-overflow", message: "Prompt is too long.", held: { ran: true } });
    expect(await met({ kind: "error", message: "the process died" })).toMatchObject({ message: "the process died", held: { ran: true } });
});

test("a turn that ends with nothing to show gets its failure synthesized ahead of done, and is held like any stopped turn", async () => {
    const read: AgentEvent = { kind: "tool_call", id: "r", name: "Read", category: "read", status: "completed", locations: [{ path: "/work/src/parser.ts" }] };
    const { error, held, writes } = await failedTurn([read, { kind: "done" }], { prompt: "fix the parser", conversationId: "frames-silent" });
    expect(error).toMatchObject({ own: true, held: { ran: true }, autoResume: "available" });
    expect(held).toHaveLength(1);
    expect(writes.activity.map(({ type }) => type)).toStrictEqual(["turn.started", "turn.error", "turn.completed"]);
});

test("a stopped turn's error frames never reach the stream, and the ledger calls it cancelled", async () => {
    const controller = new AbortController();
    const { services: s, writes } = turnServices(async function* () {
        yield { kind: "session", sessionId: "s-cancel" };
        yield { kind: "delta", text: "working" };
        controller.abort();
        yield { kind: "error", message: "aborted by the user" };
        yield { kind: "done" };
    });

    const frames = await collect(streamAgent(s, { prompt: "go", conversationId: "frames-cancel" }, controller.signal));

    expect(frames).toStrictEqual([
        MAIN_TREE_OPENING_PREAMBLE,
        { kind: "session", sessionId: "s-cancel", account: "default", provider: "claude" },
        { kind: "delta", text: "working" },
        { kind: "done" },
    ]);
    expect(writes.activity.map(({ type }) => type)).toStrictEqual(["turn.started", "turn.completed"]);
    expect(writes.usage.map(({ outcome }) => outcome)).toStrictEqual(["cancelled"]);
    expect(resumes.map(({ event }) => event.kind)).toStrictEqual(["resume-superseded", "turn-got-somewhere"]);
});

// A caller's signal can outlive the turns it starts. Each turn links into it with anySignal rather than a listener of its
// own, so one that ended unstopped leaves nothing behind on it; the test above is the stop still reaching the turn.
test("a turn that ends unstopped leaves nothing listening on its caller's signal", async () => {
    const caller = new AbortController();
    const { services: s } = turnServices(scripted([{ kind: "session", sessionId: "s-caller" }, { kind: "done" }]));

    await collect(streamAgent(s, { prompt: "go", conversationId: "frames-caller" }, caller.signal));

    expect(getEventListeners(caller.signal, "abort")).toHaveLength(0);
});

test("a routed runtime's readings are re-measured, and the cache clock dropped", async () => {
    const input: ConversationTurn = { prompt: "carry on", conversationId: "frames-codex", agent: "codex" };
    const codex = scripted([
        { kind: "session", sessionId: "thread-1" },
        { kind: "delta", text: "on it" },
        edit,
        { kind: "allowance_usage", groups: [...groups] },
        { kind: "context_usage", tokens: 3_000, contextWindow: 400_000, cachedAt: 1_700_000_000_000 },
        { kind: "usage", costUsd: 0.1, inputTokens: 10 },
        { kind: "done" },
    ]);
    const { services: s, writes } = turnServices(codex, { config: withTranslator, cliProxy: codexConnectedProxy, codexAgent: codex });

    const frames = await collect(streamAgent(s, input, undefined));

    // Nobody publishes this provider's cache lifetime, so the instant goes with the TTL it never had.
    expect(frames.find((frame) => frame.kind === "context_usage")).toStrictEqual({ kind: "context_usage", tokens: 3_000, contextWindow: 400_000 });
    expect(writes.usage).toMatchObject([{ provider: "codex", account: "codex-subscription", costUsd: 0.1 }]);
    // The reading the stream carried has no shared key to file it under, so it becomes a re-read; and the settled turn's
    // files are re-read, since a routed turn never learns which one served it.
    const scope = { providers: ["codex"] };
    await waitFor(() => expect(writes.headroomRefreshes).toStrictEqual([{ scope, maxAgeMs: 0 }, { scope, maxAgeMs: 10_000 }]), SETTLES);
});
