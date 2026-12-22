import { experimentArm } from "@intentic/agent-context/experiments";
import { getEventListeners } from "node:events";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AllowanceGroup } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../composition.js";
import { collect } from "../../harness/route-client.testing.js";
import { MAIN_TREE_OPENING_PREAMBLE, recordingLogger } from "../../harness/route-fakes.testing.js";
import { codexConnectedProxy, recordingTurnStores, services, withTranslator } from "../../harness/route-services.testing.js";
import type { ConversationEvent } from "../../conversations/actor/conversation-decide.js";
import { notedFleet } from "../../conversations/registry/agents-registry.testing.js";
import { recordProviderSuccess } from "../providers/provider-health.js";
import type { ConversationTurn } from "../../seams/turn-starter.js";
import type { AgentRequest } from "../providers/agent-request.js";
import { GUIDANCE_ON_DEMAND_REVISION } from "./decide/experiments.js";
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
    snapshot?: string,
): { readonly services: Services; readonly writes: ReturnType<typeof recordingTurnStores>["writes"]; readonly lines: Record<string, unknown>[] } => {
    const recorded = recordingTurnStores(snapshot === undefined ? {} : { snapshot });
    const { lines, logger } = recordingLogger();
    return {
        services: services({
            ...recorded.overrides,
            logger,
            git: { sync: async () => ({ status: "current" }) },
            // These frames are independent of the test host's workspace layout.
            sandboxSettings: { get: async () => SandboxSettingsSchema.parse({ workspaceMap: false, nightHours: { daily: false } }) },
            agent,
            ...notedFleet((conversationId, event) => {
                if (RESUME_EVENTS.has(event.kind)) {
                    resumes.push({ conversationId, event });
                }
            }),
            ...extra,
        }),
        writes: recorded.writes,
        lines,
    };
};

const scripted = (frames: readonly AgentEvent[]) =>
    async function* (): AsyncGenerator<AgentEvent> {
        yield* frames;
    };

// Only the lines the failure branch writes, which are the ones a refusal or a failure is triaged from.
const failureLines = (lines: readonly Record<string, unknown>[]): Record<string, unknown>[] =>
    lines.filter((line) => line["message"] === "turn failed" || line["message"] === "turn refused");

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


// The arms a conversation draws under the default settings (decide/experiments.ts). Tool search has no holdout by
// default, so its experiment is closed and the row carries no tool-search arm.
const armsOf = (conversationId: string) => ({
    stablePromptArm: experimentArm("stable-system-prompt", conversationId, 0.5),
    toolHotSetArm: experimentArm("tool-hot-set", conversationId, 0.5),
    guidanceOnDemandArm: experimentArm("guidance-on-demand", conversationId, 0.5),
    guidanceOnDemandCohort: GUIDANCE_ON_DEMAND_REVISION,
    contextPruneArm: experimentArm("context-prune", conversationId, 0.5),
    meterLineArm: experimentArm("meter-line", conversationId, 0.5),
});

test("a clean turn streams every frame once, stamps the ones that name an account, and settles into every store", async () => {
    const input: ConversationTurn = { prompt: "ship the parser", conversationId: "frames-clean", actor: "ada@example.com" };
    const {
        services: s,
        writes,
        lines,
    } = turnServices(
        scripted([
            { kind: "session", sessionId: "s-clean" },
            { kind: "delta", text: "Looking." },
            edit,
            check,
            checked,
            {
                kind: "todos",
                items: [
                    { content: "fix", status: "completed" },
                    { content: "test", status: "in_progress" },
                ],
            },
            { kind: "plan", requestId: "plan-1", text: "1. fix it" },
            { kind: "usage", costUsd: 0.25, inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, numTurns: 1, durationMs: 1_000 },
            { kind: "rate_limit_info", status: "allowed", resetsAt: 1_900_000_000 },
            { kind: "allowance_usage", groups: [...groups] },
            { kind: "compact", trigger: "auto", preTokens: 180_000, postTokens: 40_000 },
            { kind: "context_usage", tokens: 1_200, contextWindow: 200_000, cachedAt: 1_700_000_000_000 },
            { kind: "usage", costUsd: 0.5, inputTokens: 50, outputTokens: 10, numTurns: 1, durationMs: 500 },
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
        edit,
        check,
        checked,
        {
            kind: "todos",
            items: [
                { content: "fix", status: "completed" },
                { content: "test", status: "in_progress" },
            ],
        },
        { kind: "plan", requestId: "plan-1", text: "1. fix it" },
        { kind: "usage", costUsd: 0.25, inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, numTurns: 1, durationMs: 1_000, ...stamp },
        { kind: "rate_limit_info", status: "allowed", resetsAt: 1_900_000_000, ...stamp },
        { kind: "allowance_usage", groups: [...groups], ...stamp },
        { kind: "compact", trigger: "auto", preTokens: 180_000, postTokens: 40_000 },
        // A Claude subscription's own cache rule finishes the frame the stream could only half-fill.
        { kind: "context_usage", tokens: 1_200, contextWindow: 200_000, cachedAt: 1_700_000_000_000, cacheTtlMs: 3_600_000 },
        { kind: "usage", costUsd: 0.5, inputTokens: 50, outputTokens: 10, numTurns: 1, durationMs: 500, ...stamp },
        { kind: "delta", text: "Done." },
        { kind: "done" },
    ]);
    await waitFor(() => expect(writes.headroomRecords).toHaveLength(1), SETTLES);

    const row = {
        provider: "claude",
        direction: "system" as const,
        turnId: expect.any(String),
        ...stamp,
        conversationId: "frames-clean",
        title: "Ship the parser",
    };
    expect(writes.activity).toStrictEqual([
        { ...row, type: "turn.started", content: "ship the parser" },
        { ...row, sessionId: "s-clean", type: "turn.plan", content: "1. fix it", extra: { requestId: "plan-1" } },
        {
            ...row,
            sessionId: "s-clean",
            type: "turn.completed",
            // Summed, not the last frame's: a steer is a second SDK turn inside the same one.
            extra: { costUsd: 0.75, inputTokens: 150, outputTokens: 30, cacheReadTokens: 5, durationMs: 1_500, numTurns: 2 },
        },
    ]);
    expect(new Set(writes.activity.map((event) => event.turnId)).size).toBe(1);
    expect(writes.usage).toStrictEqual([
        {
            provider: "claude",
            ...stamp,
            harness: "native",
            runtime: "claude-code",
            outcome: "ok",
            conversationId: "frames-clean",
            // The ledger row joins the turn's activity and its session.
            turnId: writes.activity[0]?.turnId,
            sessionId: "s-clean",
            turns: 2,
            inputTokens: 150,
            outputTokens: 30,
            cacheReadTokens: 5,
            cacheCreationTokens: 0,
            costUsd: 0.75,
            durationMs: 1_500,
            time: expect.objectContaining({ wallMs: expect.any(Number), parts: expect.any(Object) }),
            verification: "verified",
            check: "pnpm test src/parser.test.ts",
            filesEdited: 1,
            toolCalls: 2,
            compactions: 1,
            checklistTotal: 2,
            checklistOpen: 1,
            contextTokens: 1_200,
            contextWindow: 200_000,
            searchCalls: 0,
            openingSearches: 0,
            openingListings: 0,
            failedCalls: 0,
            toolLookups: 0,
            callsBeforeTarget: 0,
            turnIndex: 0,
            // A Claude Code conversation draws the stable prompt and the hot set by default, half held out of each.
            ...armsOf("frames-clean"),
            autoPicked: undefined,
        },
    ]);
    // The first answer settles what this account last refused before the turn opened, the provider's mark and the seat's.
    expect(writes.refusalsCleared).toStrictEqual([{ provider: "claude", account: "default", askedAt: expect.any(Number) }]);
    expect(writes.seatsCleared).toStrictEqual(["default"]);
    expect(writes.headroomRecords).toStrictEqual([
        { provider: "claude", account: "default", usage: { groups: [...groups], measuredAt: expect.any(Number) } },
    ]);
    expect(writes.headroomRefreshes).toStrictEqual([]);
    expect(writes.providerRefusals).toStrictEqual([]);
    expect(writes.snapshots).toStrictEqual([{ trigger: "user" }, { trigger: "turn", label: "ship the parser" }]);
    expect(writes.checkpoints).toStrictEqual([]);
    expect(resumes).toStrictEqual([
        { conversationId: "frames-clean", event: { kind: "resume-superseded" } },
        { conversationId: "frames-clean", event: { kind: "turn-got-somewhere" } },
    ]);
    expect(failureLines(lines)).toStrictEqual([]);
    // Nothing checks the work at its end or sends it back: the card records the check it ran and passed after its edit.
    expect(s.agents.entry("frames-clean")?.proof).toStrictEqual({
        at: expect.any(Number),
        verification: "verified",
        check: "pnpm test src/parser.test.ts",
    });
    expect(s.conversations.running("frames-clean")).toBe(false);
});

test("a spent allowance naming its reset is held whole, filed as a limit, and re-measured", async () => {
    const input: ConversationTurn = { prompt: "carry on", conversationId: "frames-limit", actor: "ada@example.com", model: "opus" };
    const {
        services: s,
        writes,
        lines,
    } = turnServices(
        scripted([
            { kind: "session", sessionId: "s-limit" },
            { kind: "rate_limit_info", status: "rejected", resetsAt: 1_900_000_000 },
            { kind: "error", code: "rate_limit", message: "Claude usage limit reached." },
            { kind: "done" },
        ]),
    );

    const before = Date.now();
    const frames = await collect(streamAgent(s, input, undefined));
    const took = Date.now() - before;

    const stamp = { account: "default", actor: "ada@example.com" };
    expect(frames).toStrictEqual([
        MAIN_TREE_OPENING_PREAMBLE,
        { kind: "session", sessionId: "s-limit", ...stamp, provider: "claude" },
        { kind: "rate_limit_info", status: "rejected", resetsAt: 1_900_000_000, ...stamp },
        {
            kind: "error",
            code: "rate_limit",
            message: "Claude usage limit reached.",
            // The account that served the turn rides on its failure, so no window guesses where the pool is spent.
            account: "default",
            held: { ran: false, handoffTokens: expect.any(Number) },
            resetsAt: 1_900_000_000,
            autoResume: "available",
        },
        { kind: "done" },
    ]);
    expect(writes.providerRefusals).toStrictEqual([
        {
            provider: "claude",
            // The provider's own "try again at" rides on the refusal, so a listing reads the pool as spent until then.
            refusal: { at: expect.any(Number), kind: "limit", message: "Claude usage limit reached.", ...stamp, model: "opus", resetsAt: 1_900_000_000 },
        },
    ]);
    expect(writes.headroomRefreshes).toStrictEqual([{ scope: { providers: ["claude"], account: "default" }, maxAgeMs: 0 }]);
    // The refusal is the one record: nothing beside it says the model is off the plan.
    expect(writes.modelRefusals).toStrictEqual([]);
    expect(resumes).toStrictEqual([
        { conversationId: "frames-limit", event: { kind: "resume-superseded" } },
        {
            conversationId: "frames-limit",
            event: {
                kind: "turn-held",
                held: {
                    input: { ...input, agent: "claude", harness: "native", conversationId: "frames-limit" },
                    reason: "limit",
                    sessionId: "s-limit",
                    ran: false,
                    reopensAt: 1_900_000_000,
                    standing: { state: "no-code", paths: [], check: undefined },
                    handoffTokens: expect.any(Number),
                },
            },
        },
    ]);
    expect(failureLines(lines)).toStrictEqual([
        {
            level: "warn",
            turnId: expect.any(String),
            provider: "claude",
            harness: "native",
            code: "rate_limit",
            model: "opus",
            ...stamp,
            conversationId: "frames-limit",
            sessionId: "s-limit",
            reason: "Claude usage limit reached.",
            message: "turn refused",
        },
    ]);
    const row = {
        provider: "claude",
        direction: "system" as const,
        turnId: expect.any(String),
        ...stamp,
        conversationId: "frames-limit",
        title: "Carry on",
    };
    expect(writes.activity).toStrictEqual([
        { ...row, type: "turn.started", content: "carry on" },
        { ...row, sessionId: "s-limit", type: "turn.error", outcome: "error", error: "Claude usage limit reached." },
        { ...row, sessionId: "s-limit", type: "turn.completed" },
    ]);
    // Refused before it answered: billed nothing, and no verdict on work it never did. No frame carried a duration, so
    // the daemon's own clock measured the refusal (turn-settlement.ts): a span within the call, not a zero that only
    // holds when the turn starts and settles in the same millisecond.
    const measured = writes.usage[0]?.durationMs ?? -1;
    expect(measured).toBeGreaterThanOrEqual(0);
    expect(measured).toBeLessThanOrEqual(took);
    const wallMs = writes.usage[0]?.time?.wallMs ?? -1;
    expect(wallMs).toBeGreaterThanOrEqual(measured);
    expect(wallMs).toBeLessThanOrEqual(took);
    expect(writes.usage).toStrictEqual([
        {
            provider: "claude",
            ...stamp,
            model: "opus",
            modelRequested: "opus",
            harness: "native",
            runtime: "claude-code",
            outcome: "error",
            errorCode: "rate_limit",
            errorMessage: "Claude usage limit reached.",
            conversationId: "frames-limit",
            turnId: writes.activity[0]?.turnId,
            sessionId: "s-limit",
            turns: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            costUsd: 0,
            durationMs: measured,
            time: { wallMs, parts: expect.any(Object) },
            turnIndex: 0,
            ...armsOf("frames-limit"),
            autoPicked: undefined,
        },
    ]);
});

test("an outage goes out as the breaker's retry frame, and remembers the session for the resume", async () => {
    const input: ConversationTurn = { prompt: "keep going", conversationId: "frames-outage" };
    const {
        services: s,
        writes,
        lines,
    } = turnServices(
        scripted([
            { kind: "session", sessionId: "s-outage" },
            { kind: "error", code: "provider-outage", message: "Anthropic is overloaded." },
            { kind: "done" },
        ]),
    );

    const frames = await collect(streamAgent(s, input, undefined));

    expect(frames).toStrictEqual([
        MAIN_TREE_OPENING_PREAMBLE,
        { kind: "session", sessionId: "s-outage", account: "default", provider: "claude" },
        {
            kind: "error",
            code: "provider-outage",
            message: "Anthropic is overloaded.",
            account: "default",
            autoResume: "available",
            outage: { retryAt: expect.any(Number) },
            retries: { made: 0, max: 6 },
        },
        { kind: "done" },
    ]);
    expect(resumes).toStrictEqual([
        { conversationId: "frames-outage", event: { kind: "resume-superseded" } },
        {
            conversationId: "frames-outage",
            event: {
                kind: "turn-held",
                held: { input: { ...input, agent: "claude", harness: "native", conversationId: "frames-outage" }, reason: "outage", sessionId: "s-outage", ran: false },
            },
        },
    ]);
    expect(writes.providerRefusals).toStrictEqual([]);
    expect(writes.headroomRefreshes).toStrictEqual([]);
    expect(failureLines(lines)).toStrictEqual([
        {
            level: "warn",
            turnId: expect.any(String),
            provider: "claude",
            harness: "native",
            code: "provider-outage",
            account: "default",
            conversationId: "frames-outage",
            sessionId: "s-outage",
            reason: "Anthropic is overloaded.",
            message: "turn refused",
        },
    ]);
});

test("a refused credential is promised a re-mint and held for it, unless the turn is itself the re-mint", async () => {
    const input: ConversationTurn = { prompt: "go", conversationId: "frames-token" };
    const refusal = scripted([
        { kind: "session", sessionId: "s-token" },
        { kind: "error", code: "claude-token-refused", message: "401 invalid bearer token" },
        { kind: "done" },
    ]);
    const { services: s, writes } = turnServices(refusal);

    const frames = await collect(streamAgent(s, input, undefined));

    expect(frames).toStrictEqual([
        MAIN_TREE_OPENING_PREAMBLE,
        { kind: "session", sessionId: "s-token", account: "default", provider: "claude" },
        { kind: "error", code: "claude-token-refused", message: "401 invalid bearer token", account: "default", autoResume: "scheduled" },
        { kind: "done" },
    ]);
    expect(writes.providerRefusals).toStrictEqual([
        { provider: "claude", refusal: { at: expect.any(Number), kind: "auth", message: "401 invalid bearer token", account: "default" } },
    ]);
    expect(writes.headroomRefreshes).toStrictEqual([{ scope: { providers: ["claude"], account: "default" }, maxAgeMs: 0 }]);
    expect(resumes).toStrictEqual([
        { conversationId: "frames-token", event: { kind: "resume-superseded" } },
        {
            conversationId: "frames-token",
            event: {
                kind: "turn-held",
                held: {
                    input: { ...input, agent: "claude", harness: "native", conversationId: "frames-token" },
                    reason: "auth",
                    sessionId: "s-token",
                    ran: false,
                    remint: { account: "default", refusedToken: "tok-xyz" },
                },
            },
        },
    ]);

    resumes.length = 0;
    const again = turnServices(refusal);
    const rerun = await collect(streamAgent(again.services, { ...input, conversationId: "frames-token-again", resume: "auth" }, undefined));
    expect(rerun.find((frame) => frame.kind === "error")).toStrictEqual({
        kind: "error",
        code: "claude-token-refused",
        message: "401 invalid bearer token",
        account: "default",
    });
    expect(resumes).toStrictEqual([
        { conversationId: "frames-token-again", event: { kind: "resume-superseded" } },
        { conversationId: "frames-token-again", event: { kind: "turn-got-somewhere" } },
    ]);
});

// 2026-11-24, ferret-c2eb: the re-mint's re-run worked for 8 hours, then the sandbox's next rotation refused its token.
test("a re-mint's own re-run refused after it ran is held for another re-mint", async () => {
    const input: ConversationTurn = { prompt: "go", conversationId: "frames-token-later", resume: "auth" };
    const later = scripted([
        { kind: "session", sessionId: "s-later" },
        { kind: "delta", text: "hours of work" },
        { kind: "error", code: "claude-token-refused", message: "Failed to authenticate: OAuth token revoked." },
        { kind: "done" },
    ]);
    const { services: s } = turnServices(later);

    const frames = await collect(streamAgent(s, input, undefined));

    expect(frames.find((frame) => frame.kind === "error")).toMatchObject({ code: "claude-token-refused", autoResume: "scheduled" });
    expect(resumes.find(({ event }) => event.kind === "turn-held")).toStrictEqual({
        conversationId: "frames-token-later",
        event: {
            kind: "turn-held",
            held: {
                input: { ...input, agent: "claude", harness: "native", conversationId: "frames-token-later" },
                reason: "auth",
                sessionId: "s-later",
                ran: true,
                remint: { account: "default", refusedToken: "tok-xyz" },
            },
        },
    });
});

test("a turn that ends with nothing to show gets its failure synthesized ahead of done, and is held like any stopped turn", async () => {
    const { services: s, writes } = turnServices(
        scripted([
            { kind: "tool_call", id: "call-read", name: "Read", category: "read", status: "completed", locations: [{ path: "/work/src/parser.ts" }] },
            { kind: "done" },
        ]),
    );

    const frames = await collect(streamAgent(s, { prompt: "fix the parser", conversationId: "frames-silent" }, undefined));

    const sentence =
        "The turn ended with nothing to show for it: 1 tool call and then a stop, no reply and no change to a file. Nothing failed: the session is intact, so carrying on continues from where it stopped.";
    expect(frames).toStrictEqual([
        MAIN_TREE_OPENING_PREAMBLE,
        { kind: "tool_call", id: "call-read", name: "Read", category: "read", status: "completed", locations: [{ path: "/work/src/parser.ts" }] },
        { kind: "error", message: sentence, own: true, account: "default", held: { ran: true }, autoResume: "available" },
        { kind: "done" },
    ]);
    expect(writes.activity.map(({ type, error }) => ({ type, error }))).toStrictEqual([
        { type: "turn.started", error: undefined },
        { type: "turn.error", error: sentence },
        { type: "turn.completed", error: undefined },
    ]);
    expect(resumes.map(({ event }) => event.kind)).toStrictEqual(["resume-superseded", "turn-held"]);
});

test("a stopped turn's error frames never reach the stream, and the ledger calls it cancelled", async () => {
    const controller = new AbortController();
    const {
        services: s,
        writes,
        lines,
    } = turnServices(async function* () {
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
    expect(failureLines(lines)).toStrictEqual([]);
    expect(resumes).toStrictEqual([
        { conversationId: "frames-cancel", event: { kind: "resume-superseded" } },
        { conversationId: "frames-cancel", event: { kind: "turn-got-somewhere" } },
    ]);
});

// A caller's signal can outlive the turns it starts. Each turn links into it with anySignal rather than a listener of its
// own, so one that ended unstopped leaves nothing behind on it; the test above is the stop still reaching the turn.
test("a turn that ends unstopped leaves nothing listening on its caller's signal", async () => {
    const caller = new AbortController();
    const { services: s } = turnServices(scripted([{ kind: "session", sessionId: "s-caller" }, { kind: "done" }]));

    await collect(streamAgent(s, { prompt: "go", conversationId: "frames-caller" }, caller.signal));

    expect(getEventListeners(caller.signal, "abort")).toHaveLength(0);
});

test("a routed runtime's readings are re-measured, the cache clock dropped, and what it proved filed on its card", async () => {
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

    const stamp = { account: "codex-subscription" };
    expect(frames).toStrictEqual([
        // Planning's own notes, disclosed before the runtime says anything: where its files live and what runs after it
        // lands. No spawning note: Codex reaches the daemon's subagents server over the door, which carries its own words.
        MAIN_TREE_OPENING_PREAMBLE,
        { kind: "session", sessionId: "thread-1", ...stamp, provider: "codex" },
        { kind: "delta", text: "on it" },
        { kind: "text_end" },
        edit,
        { kind: "allowance_usage", groups: [...groups], ...stamp },
        // Nobody publishes this provider's cache lifetime, so the instant goes with the TTL it never had.
        { kind: "context_usage", tokens: 3_000, contextWindow: 400_000 },
        { kind: "usage", costUsd: 0.1, inputTokens: 10, ...stamp },
        { kind: "done" },
    ]);
    await waitFor(() => expect(writes.headroomRefreshes).toHaveLength(2), SETTLES);
    expect(writes.headroomRefreshes).toStrictEqual([
        // The reading the stream carried, with no shared key to file it under, becomes a re-read instead.
        { scope: { providers: ["codex"] }, maxAgeMs: 0 },
        // And the settled turn's files are re-read, since a routed turn never learns which one served it.
        { scope: { providers: ["codex"] }, maxAgeMs: 10_000 },
    ]);
    // It edited and checked nothing, which its card says; nothing sends it back to prove it, whatever runtime ran it.
    expect(s.agents.entry("frames-codex")?.proof).toStrictEqual({ at: expect.any(Number), verification: "unproven" });
    expect(s.conversations.running("frames-codex")).toBe(false);
});
