import type { AgentJob, AgentWatch } from "@intentic/sandbox-contract/schemas/agents";
import { idleConversation } from "../../actor/conversation-state.js";
import type { PersistedAgent } from "../agents-store.js";
import { conversationEntry } from "../agents-store.testing.js";
import { leftOpenFlag, liveReadings, reportedOpenWork } from "./agent-summary.js";

const idle = idleConversation();
const context = { tokens: 50_000, window: 200_000, session: "s-1" };
const kept = conversationEntry({ sessionId: "s-1", context });

test("lists a runner conversation's jobs and watches after this sandbox's own, read again for each new actor state", () => {
    const job = (id: string): AgentJob => ({ id, label: id, session: `job-${id}`, startedAt: 1 });
    const watch: AgentWatch = { id: "watch-1", note: "CI", intervalSeconds: 60, deadlineAt: 2 };
    const state = { ...idle, jobs: [job("here")], runnerJobs: [job("there")], runnerWatches: [watch] };
    const readings = liveReadings(kept, state);
    expect(readings.jobs?.map((one) => one.id)).toEqual(["here", "there"]);
    expect(readings.watches).toEqual([watch]);
    // The state is replaced whole by every event, which is the change signal the memo goes by.
    expect(liveReadings(kept, state)).toBe(readings);
    expect(liveReadings(kept, { ...state, runnerJobs: [] }).jobs?.map((one) => one.id)).toEqual(["here"]);
});

test("shows the live turn's context fill, else what the last settled turn of the same session kept, never another session's", () => {
    const live = { ...idle, turn: { ...idle.turn, contextTokens: 90_000, contextWindow: 200_000 } };
    const moved = { ...idle, turn: { ...idle.turn, sessionId: "s-2" } };
    const cleared = conversationEntry({ context });
    expect([liveReadings(kept, live), liveReadings(kept, idle), liveReadings(kept, undefined), liveReadings(kept, moved), liveReadings(cleared, idle)].map((one) => one.contextTokens)).toEqual([
        90_000,
        50_000,
        50_000,
        undefined,
        undefined,
    ]);
});

// A home starts fresh by itself, and a fresh session on a runner would start without the record kept here.
test("says starting fresh pays by how large the context is, never of a home nor of a conversation on a runner", () => {
    const filled = (tokens: number, over: Partial<PersistedAgent> = {}) =>
        liveReadings(conversationEntry({ sessionId: "s-1", context: { tokens, window: 1_000_000, session: "s-1" }, ...over }), undefined).freshPays;
    expect([80_000, 120_000, 210_000].map((tokens) => filled(tokens))).toEqual([undefined, "cold", "now"]);
    expect(filled(210_000, { identity: { home: true } })).toBeUndefined();
    expect(filled(210_000, { placement: { kind: "worktree", branch: "agent/c1", repos: [], runner: "runner-1" } })).toBeUndefined();
});

// A provider keeps the prompt cache per account and model, so a pick of another leaves it, and holding it warm buys nothing.
test("says the next message leaves its cache where a pick moved it to another account or model, once the turn is over", () => {
    const cache = { at: 1_000, ttlMs: 3_600_000 };
    const over = { ...idle, turn: { ...idle.turn, promptCache: cache, keepable: { budget: 3 } } };
    const wrote = { ...context, account: "a", model: "opus[1m]" };
    const picking = (pick: { account?: string; model?: string } | undefined, state = over) =>
        liveReadings(
            conversationEntry({
                sessionId: "s-1",
                context: wrote,
                profile: { provider: "claude", harness: "native", account: "a", model: "opus[1m]" },
                ...(pick === undefined ? {} : { pick: { provider: "claude", harness: "native", at: 1, ...pick } }),
            }),
            state,
        ).promptCache;
    // The same model with a longer window is the same cache.
    for (const still of [picking(undefined), picking({ account: "a", model: "opus" })]) {
        expect(still).toMatchObject({ ...cache, keepableUntil: expect.any(Number) });
        expect(still?.left).toBeUndefined();
    }
    expect([picking({ account: "b" }), picking({ model: "sonnet" })]).toEqual([{ ...cache, left: true }, { ...cache, left: true }]);
});

// 2026-12-24: half of what flew a card into Attention asked nobody anything.
test("asks for a person over a question or something only they can do, never over work it could still do", () => {
    const flag = (kind?: "work" | "owner", asks?: "yes-no") =>
        leftOpenFlag(
            conversationEntry({ leftOpen: { at: 1, run: "r", items: [{ id: "i", text: "x", ...(kind === undefined ? {} : { kind }), ...(asks === undefined ? {} : { asks }) }] } }),
            idle,
            { status: "idle", atWork: {}, stale: false },
        );
    expect([flag("owner", "yes-no"), flag("owner"), flag("work"), flag()]).toEqual([{ leftOpen: true }, { leftOpen: true }, {}, {}]);
});

// 2026-12-25: seven steps an orchestrator was about to take were offered under the one question it had asked.
test("holds back what its closing offers while what it started still works, and keeps what it asks", () => {
    const asked = { id: "q", kind: "owner", asks: "yes-no", text: "Retire the unused exports?" } as const;
    const offered = { id: "w", kind: "work", text: "Fix the export's column order" } as const;
    const entry = conversationEntry({ leftOpen: { at: 1, run: "r", items: [asked, offered] } });
    const shown = (atWork: { subagents?: { running: number } }) => reportedOpenWork(entry, idle, { status: "idle", atWork, stale: false }).leftOpen?.items;
    expect([shown({ subagents: { running: 1 } }), shown({ subagents: { running: 0 } })]).toEqual([[asked], [asked, offered]]);
});

// 2026-12-26: for the seconds a model took to read each closing, the chat stood at the questions just answered.
test("shows nothing of a list its reader has written since, until the closing after is read", () => {
    const entry = conversationEntry({ leftOpen: { at: 1, run: "r", items: [{ id: "q", kind: "owner", asks: "yes-no", text: "Retire the unused exports?" }] } });
    const drawn = (stale: boolean) => {
        const now = { status: "idle", atWork: {}, stale } as const;
        return [reportedOpenWork(entry, idle, now).leftOpen, leftOpenFlag(entry, idle, now)];
    };
    expect([drawn(true), drawn(false)]).toEqual([[undefined, {}], [entry.leftOpen, { leftOpen: true }]]);
});

// 2026-12-30, pen-4uny: 43 workers of a parent on a runner stood in Attention over questions their parent had asked them to list.
test("a supervised child's record of what it left open calls nobody, and a person's own session's does", () => {
    const leftOpen = { at: 1, run: "r", items: [{ id: "q", kind: "owner", asks: "yes-no", text: "Retire the unused exports?" }] } satisfies PersistedAgent["leftOpen"];
    const now = { status: "idle", atWork: {}, stale: false } as const;
    const drawn = (identity: PersistedAgent["identity"]) => {
        const entry = conversationEntry({ identity, leftOpen });
        return [reportedOpenWork(entry, idle, now).leftOpen, leftOpenFlag(entry, idle, now)];
    };
    expect(drawn({ startedBy: "agent:p1" })).toEqual([undefined, {}]);
    expect(drawn({ startedBy: "ann@example.test" })).toEqual([leftOpen, { leftOpen: true }]);
    expect(drawn({ fresh: { of: "p1", kind: "ask", at: 1 } })).toEqual([leftOpen, { leftOpen: true }]);
});
