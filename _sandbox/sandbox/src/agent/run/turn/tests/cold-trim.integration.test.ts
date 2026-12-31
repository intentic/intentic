import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { TRIM_KEEPS_RESULTS } from "@intentic/sandbox-contract/schemas/providers/handoff";
import type { UsageTurn } from "@intentic/sandbox-contract/schemas/providers/usage";
import type { ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { Services } from "../../../../composition.js";
import type { PersistedAgent } from "../../../../conversations/registry/agents-store.js";
import { conversationEntry } from "../../../../conversations/registry/agents-store.testing.js";
import { services as routeServices, recordingTurnStores } from "../../../../harness/route-services.testing.js";
import { collect } from "../../../../harness/route-client.testing.js";
import { claudeReading } from "../../../providers/claude/claude-usage.testing.js";
import { streamAgent } from "../../stream-agent.js";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { coldTrimTurn } from "../cold-trim.js";

let store: string;
beforeEach(async () => {
    store = await mkdtemp(join(tmpdir(), "cold-trim-"));
    await mkdir(join(store, "projects", "project"), { recursive: true });
});
afterEach(async () => {
    await rm(store, { recursive: true, force: true });
});
const path = () => join(store, "projects", "project", "session.jsonl");
// `lastAt`, when given, stamps every request with what the CLI files beside it (when it ran, what it read, the 5-minute
// write), so the session alone can say when the cache went cold; the last request runs at `lastAt`.
const transcript = (lastAt?: number): string => {
    const usage = {
        input_tokens: 2,
        cache_read_input_tokens: 150_000,
        cache_creation_input_tokens: 100,
        output_tokens: 10,
        cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 0 },
    };
    const reads = Array.from({ length: TRIM_KEEPS_RESULTS + 2 }, (_, i) => [
        {
            type: "assistant",
            ...(lastAt === undefined ? {} : { timestamp: new Date(lastAt - (TRIM_KEEPS_RESULTS + 1 - i) * 1000).toISOString() }),
            message: { content: [{ type: "tool_use", id: `t${i}`, name: "Read", input: { file_path: `/file${i}` } }], ...(lastAt === undefined ? {} : { usage }) },
        },
        { type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${i}`, content: "file content\n".repeat(20) }] } },
    ]).flat();
    const chain = [...reads, { type: "user", message: { content: "Preserve this unanswered instruction" } }];
    return chain.map((entry, i) => `${JSON.stringify({ uuid: `u${i}`, parentUuid: i === 0 ? null : `u${i - 1}`, sessionId: "session", ...entry })}\n`).join("");
};
const services = (ledger: readonly UsageTurn[] = [], entry: Partial<PersistedAgent> = {}) =>
    unstubbed<Services>("services", {
        agents: unstubbed<Services["agents"]>("agents", { entry: () => conversationEntry({ sessionId: "session", ...entry }) }),
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { sessionStore: async () => store }),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {} }),
        usage: unstubbed<Services["usage"]>("usage", { turns: async () => [...ledger] }),
    });
const trim = (
    turn: Parameters<typeof coldTrimTurn>[1],
    held: boolean,
    basis: Parameters<typeof coldTrimTurn>[4],
    ledger?: readonly UsageTurn[],
    entry?: Partial<PersistedAgent>,
) => coldTrimTurn(services(ledger, entry), turn, SandboxSettingsSchema.parse({}), held, basis);
const basis = { contextTokens: 150_000, promptCache: { at: 1, ttlMs: 300_000 } };
const input = () => ({ prompt: "continue", agent: "claude" as const, sessionId: "session", conversationId: "cold" });

test("a large cold session resumes as a trimmed copy, every conversation's, and the original stays", async () => {
    const original = transcript();
    await writeFile(path(), original);
    const result = await trim(input(), false, basis);
    expect(result?.stamps).toEqual({ coldTrimmed: 2 });
    expect(result?.turn.sessionId).not.toBe("session");
    expect(await readFile(join(store, "projects", "project", `${result?.turn.sessionId}.jsonl`), "utf8")).toContain("Preserve this unanswered instruction");
    expect(result?.event).toMatchObject({ mode: "trim", cleared: 2, from: 150_000 });
    expect(await readFile(path(), "utf8")).toBe(original);
});

test("a press on Continue and a re-run are trimmed as a message is; a hand-off's turn and one asked for whole are not", async () => {
    await writeFile(path(), transcript());
    expect((await trim({ ...input(), resume: "continued" }, false, basis))?.stamps).toEqual({ coldTrimmed: 2 });
    expect((await trim({ ...input(), resume: "door" }, false, basis))?.stamps).toEqual({ coldTrimmed: 2 });
    expect(await trim({ ...input(), resume: "summarized" }, false, basis)).toBeUndefined();
    expect(await trim({ ...input(), carryWhole: true }, false, basis)).toBeUndefined();
    expect(await trim(input(), true, basis)).toBeUndefined();
    expect(await trim(input(), false, undefined)).toBeUndefined();
});

// The prompt cache is the account's and the model's: moved off either, a session is read whole again a minute after its last turn.
test.each<[boolean, string, Partial<PersistedAgent>]>([
    [true, "picked another account since", { profile: { provider: "claude", harness: "native", account: "b" } }],
    [true, "picked another model since", { profile: { provider: "claude", harness: "native", account: "a", model: "sonnet" } }],
    [true, "picked one that stands until its next turn", { pick: { provider: "claude", harness: "native", account: "b", at: 1 } }],
    [true, "is on a runner, whose record drops the session as a turn on another account begins", { sessionId: undefined, profile: { provider: "claude", harness: "native", account: "b" } }],
    [false, "ran elsewhere before a session it has left", { context: { tokens: 150_000, window: 1_000_000, session: "older", account: "b" } }],
    [false, "never said what it ran on", { context: { tokens: 150_000, window: 1_000_000, session: "session" }, profile: { provider: "claude", harness: "native" } }],
])("a warm session is trimmed (%p) where its conversation %s", async (trims, _name, entry) => {
    await writeFile(path(), transcript());
    const warm = { contextTokens: 150_000, promptCache: { at: Date.now(), ttlMs: 3_600_000 } };
    const ranOn = { tokens: 150_000, window: 1_000_000, session: "session", account: "a", model: "opus[1m]" };
    const profile = { provider: "claude", harness: "native", account: "a", model: "opus" } as const;
    const result = await trim({ ...input(), harness: "native" }, false, warm, [], { context: ranOn, profile, ...entry });
    expect(result?.stamps).toEqual(trims ? { coldTrimmed: 2 } : undefined);
});

// Planning moves it only after the session is settled, so the trim asks the same question first.
test("a warm session on an account whose allowance ran out is trimmed, since the sandbox sends the turn on another", async () => {
    await writeFile(path(), transcript());
    // SAFETY: the route reads only an account's id and label.
    const accounts = [{ id: "a", label: "first" }, { id: "b", label: "second" }] as OauthAccount[];
    const refusal: ProviderRefusal = { at: Date.now(), kind: "limit", message: "Usage limit reached.", account: "a", model: "opus" };
    const profile = { provider: "claude", harness: "native", account: "a", model: "opus" } as const;
    const entry = { profile, context: { tokens: 150_000, window: 1_000_000, session: "session", account: "a", model: "opus" } };
    const trimmed = (refusals: readonly ProviderRefusal[]) =>
        coldTrimTurn(
            {
                ...services([], entry),
                perf: unstubbed<Services["perf"]>("perf", { track: (_op, _fields, run) => run() }),
                claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list: async () => accounts }),
                claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => ({}) }),
                accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => ({ b: claudeReading({ five_hour: { utilization: 5 } }) }) }),
                providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {
                    onFile: async () => ({ claude: refusals }),
                    offPlan: async () => [],
                    flapping: async () => new Set(),
                }),
                conversations: unstubbed<Services["conversations"]>("conversations", { state: () => undefined }),
            },
            { ...input(), harness: "native" },
            SandboxSettingsSchema.parse({}),
            false,
            { contextTokens: 150_000, promptCache: { at: Date.now(), ttlMs: 3_600_000 } },
        );
    expect((await trimmed([refusal]))?.stamps).toEqual({ coldTrimmed: 2 });
    expect(await trimmed([])).toBeUndefined();
});

test("a compacted session is trimmed too, on what it holds since", async () => {
    const boundary = [
        { uuid: "b", parentUuid: null, type: "system", subtype: "compact_boundary" },
        { uuid: "s", parentUuid: "b", type: "user", isCompactSummary: true, message: { content: "What came before, summarised" } },
    ];
    const before = JSON.stringify({ uuid: "old", parentUuid: null, type: "user", message: { content: "Said before the compaction" } });
    const since = transcript().replace('"parentUuid":null', '"parentUuid":"s"');
    await writeFile(path(), `${[before, ...boundary.map((entry) => JSON.stringify(entry))].join("\n")}\n${since}`);
    const result = await trim(input(), false, basis);
    expect(result?.stamps).toEqual({ coldTrimmed: 2 });
    const copy = await readFile(join(store, "projects", "project", `${result?.turn.sessionId}.jsonl`), "utf8");
    expect(copy).toContain("What came before, summarised");
    expect(copy).not.toContain("Said before the compaction");
});

test("after a restart the session file says when the cache went cold, and a cold one trims", async () => {
    await writeFile(path(), transcript(Date.now() - 10 * 60_000));
    const result = await trim(input(), false, undefined);
    expect(result?.stamps).toEqual({ coldTrimmed: 2 });
    expect(result?.turn.sessionId).not.toBe("session");
    expect(result?.event).toMatchObject({ mode: "trim", cleared: 2, from: 150_102 });
});

test("after a restart a cache still inside its lifetime stays whole, and so does one a keep-warm refresh renewed", async () => {
    await writeFile(path(), transcript(Date.now() - 60_000));
    expect(await trim(input(), false, undefined)).toBeUndefined();
    const lastAt = Date.now() - 10 * 60_000;
    await writeFile(path(), transcript(lastAt));
    const turn = input();
    const at = Date.now() - 60_000;
    const spent = { turns: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 150_000, cacheCreationTokens: 0, costUsd: 0.07, durationMs: 900 };
    const refresh = (conversationId: string): UsageTurn =>
        ({ at, day: new Date(at).toISOString().slice(0, 10), provider: "claude", harness: "native", outcome: "ok", conversationId, purpose: "keep-warm", ...spent });
    expect(await trim(turn, false, undefined, [refresh(turn.conversationId)])).toBeUndefined();
    // Another conversation's refresh renews nothing here.
    expect((await trim(turn, false, undefined, [refresh("other")]))?.stamps).toEqual({ coldTrimmed: 2 });
});

test("the streamed follow-up retains the pre-begin cache clock, discloses the trim and files its stamps", async () => {
    await writeFile(path(), transcript());
    const turn = input();
    const recorded = recordingTurnStores();
    let resumed: string | undefined;
    const deps = routeServices({
        ...recorded.overrides,
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { sessionStore: async () => store }),
        async *agent(request): AsyncGenerator<AgentEvent> {
            resumed = request.spec.sessionId;
            yield { kind: "session", sessionId: resumed ?? "new" };
            yield { kind: "delta", text: "Done." };
            yield { kind: "usage", inputTokens: 10, outputTokens: 10, costUsd: 0, numTurns: 1, durationMs: 1 };
            yield { kind: "done" };
        },
    });
    await deps.conversations.send(
        turn.conversationId,
        {
            kind: "begin",
            turn: { conversationId: turn.conversationId, prompt: "earlier", isolated: false, profile: { provider: "claude", harness: "native" } },
        },
        1,
    ).settled;
    deps.conversations.send(turn.conversationId, { kind: "frame", frame: { kind: "session", sessionId: "session" } }, 2);
    deps.conversations.send(
        turn.conversationId,
        { kind: "frame", frame: { kind: "context_usage", tokens: 150_000, contextWindow: 200_000, cachedAt: 1, cacheTtlMs: 300_000 } },
        3,
    );
    await deps.conversations.send(turn.conversationId, { kind: "settle" }, 4).settled;
    const frames = await collect(streamAgent(deps, turn, undefined));
    expect(frames.find((frame) => frame.kind === "handoff")).toMatchObject({ kind: "handoff", mode: "trim", cleared: 2, from: 150_000 });
    expect(resumed).toEqual(expect.any(String));
    expect(resumed).not.toBe("session");
    expect(recorded.writes.usage.at(-1)).toMatchObject({ coldTrimmed: 2 });
});
