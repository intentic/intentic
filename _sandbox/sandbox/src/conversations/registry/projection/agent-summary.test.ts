import type { AgentJob, AgentWatch } from "@intentic/sandbox-contract/schemas/agents";
import { idleConversation } from "../../actor/conversation-state.js";
import type { PersistedAgent } from "../agents-store.js";
import { conversationEntry } from "../agents-store.testing.js";
import { describedBy, liveReadings } from "./agent-summary.js";

// SAFETY: liveReadings reads only `unfinished`, `context` and `sessionId` off the entry, which this one leaves absent.
const entry = {} as PersistedAgent;
const job = (id: string): AgentJob => ({ id, label: id, session: `job-${id}`, startedAt: 1 });
const watch: AgentWatch = { id: "watch-1", note: "CI", intervalSeconds: 60, deadlineAt: 2 };

describe("a card's jobs and watches", () => {
    test("list a runner conversation's, held by its runner, after this sandbox's own", () => {
        const readings = liveReadings(entry, { ...idleConversation(), jobs: [job("here")], runnerJobs: [job("there")], runnerWatches: [watch] });
        expect(readings.jobs?.map((one) => one.id)).toEqual(["here", "there"]);
        expect(readings.watches).toEqual([watch]);
    });

    test("stay absent when neither holds any", () => {
        const readings = liveReadings(entry, idleConversation());
        expect(readings.jobs).toBeUndefined();
        expect(readings.watches).toBeUndefined();
    });
});

describe("a card's land clock", () => {
    test("counts from when its land began, while one is under way", () => {
        const idle = idleConversation();
        expect(liveReadings(entry, { ...idle, turn: { ...idle.turn, landing: true, landingSince: 4_000 } }).landingSince).toBe(4_000);
    });

    test("stays absent with no land under way", () => {
        expect(liveReadings(entry, idleConversation()).landingSince).toBeUndefined();
    });
});

describe("a card's context fill", () => {
    const kept = { tokens: 50_000, window: 200_000, session: "s-1" };
    // SAFETY: as `entry`, plus the fields the fill reads off it.
    const withKept = { sessionId: "s-1", context: kept } as PersistedAgent;

    test("is the live turn's reading while it has one", () => {
        const idle = idleConversation();
        const live = liveReadings(withKept, { ...idle, turn: { ...idle.turn, contextTokens: 90_000, contextWindow: 200_000 } });
        expect([live.contextTokens, live.contextWindow]).toEqual([90_000, 200_000]);
    });

    test("falls back to what the last settled turn kept, after a restart or in a turn yet to report", () => {
        const readings = liveReadings(withKept, idleConversation());
        expect([readings.contextTokens, readings.contextWindow]).toEqual([50_000, 200_000]);
        expect(liveReadings(withKept, undefined).contextTokens).toBe(50_000);
    });

    test("never shows another session's fill", () => {
        const idle = idleConversation();
        expect(liveReadings(withKept, { ...idle, turn: { ...idle.turn, sessionId: "s-2" } }).contextTokens).toBeUndefined();
        // SAFETY: as `withKept`, its session cleared.
        expect(liveReadings({ context: kept } as PersistedAgent, idle).contextTokens).toBeUndefined();
    });
});

describe("a card's word that starting fresh pays", () => {
    const filled = (tokens: number, over: Parameters<typeof conversationEntry>[0] = {}): PersistedAgent =>
        conversationEntry({ ...over, sessionId: "s-1", context: { tokens, window: 1_000_000, session: "s-1" } });

    test("follows how large the conversation's context is", () => {
        expect([80_000, 120_000, 210_000].map((tokens) => liveReadings(filled(tokens), undefined).freshPays)).toEqual([undefined, "cold", "now"]);
    });

    test("is never said of a home, which starts fresh by itself, nor of a conversation on a runner, which may not know the ask", () => {
        const home = filled(210_000);
        expect(liveReadings({ ...home, identity: { ...home.identity, home: true } }, undefined).freshPays).toBeUndefined();
        const placed = filled(210_000);
        const onRunner: PersistedAgent = {
            ...placed,
            placement: { kind: "worktree", branch: "agent/c1", repos: [], runner: "runner-1" },
        };
        expect(liveReadings(onRunner, undefined).freshPays).toBeUndefined();
    });
});

describe("a card's projection is memoized", () => {
    test("the live readings are projected once per actor state and entry, and again for a new one of either", () => {
        const state = { ...idleConversation(), jobs: [job("here")] };
        const first = liveReadings(entry, state);
        expect(liveReadings(entry, state)).toBe(first);
        // An event replaces the state whole, which is the change signal the memo goes by.
        const next = { ...state, jobs: [job("here"), job("also")] };
        expect(liveReadings(entry, next).jobs?.map((one) => one.id)).toEqual(["here", "also"]);
        // SAFETY: as `entry`, plus the one field liveReadings reads off it.
        const unfinished = { unfinished: { steps: { total: 3, open: 1 } } } as PersistedAgent;
        expect(liveReadings(unfinished, state).checklist).toEqual({ done: 2, total: 3 });
    });

    test("what an entry says is projected once per entry object", () => {
        const described = conversationEntry();
        const first = describedBy(described);
        expect(describedBy(described)).toBe(first);
        const renamed = conversationEntry({ profile: { ...described.profile, model: "another" } });
        expect(describedBy(renamed)).not.toBe(first);
        expect(describedBy(renamed).model).toBe("another");
    });
});
