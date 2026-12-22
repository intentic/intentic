import { ciFixConversationId, fixAttemptId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { startable, unaskedRoom } from "./unasked-rule.js";

const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const NOW = 1_800_000_000_000;
const HOUR = 60 * 60_000;

const agent = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
    id,
    status: "running",
    provider: "claude",
    harness: "native",
    attention: { ...NO_ATTENTION },
    updatedAt: 1_000,
    ...over,
});

const base = (run: number): string => ciFixConversationId("web", run);
// Each a minute newer than the one before, all of them from the last hour.
const owed = (run: number, since = NOW - HOUR + run * 60_000) => ({ id: base(run), since });
const ids = (problems: readonly { readonly id: string }[]): string[] => problems.map(({ id }) => id);

// Once per problem: a fix that failed hands it to the reader instead of being started again.
test("the newest come first, and one any attempt was ever made at never comes at all, whatever became of the attempt", () => {
    const all = [owed(1), owed(2), owed(3), owed(4), owed(5)];
    expect(ids(startable(all, [], NOW))).toEqual([5, 4, 3, 2, 1].map(base));
    expect(ids(startable(all, [base(1), fixAttemptId(base(2), 2), base(3)], NOW))).toEqual([base(5), base(4)]);
});

// The day the job goes on the ladder must not start an agent on every issue open for a year.
test("one that last moved more than three days ago is left for a press, until it moves again", () => {
    const stale = owed(1, NOW - 4 * 24 * HOUR);
    expect(ids(startable([stale, owed(2)], [], NOW))).toEqual([base(2)]);
    expect(ids(startable([{ ...stale, since: NOW - HOUR }], [], NOW))).toEqual([base(1)]);
});

test("agents working or waiting on an allowance take the room; parked and ended ones do not", () => {
    const live = [
        agent(base(11)),
        agent(base(12), { status: "awaiting", attention: { ...NO_ATTENTION, question: true } }),
        agent(base(13), { status: "error" }),
        agent(base(14), { status: "error", failureCode: "rate_limit" }),
    ];
    expect(unaskedRoom([], [], NOW)).toEqual({ atOnce: 3, today: 12 });
    expect(unaskedRoom(live, [], NOW).atOnce).toBe(1);
    expect(unaskedRoom([...live, agent(base(15)), agent(base(16))], [], NOW).atOnce).toBe(0);
});

test("a day's starts are capped, and a start older than a day no longer counts", () => {
    const started = Array.from({ length: 11 }, (_, index) => NOW - index * HOUR);
    expect(unaskedRoom([], started, NOW).today).toBe(1);
    expect(unaskedRoom([], [...started, NOW - 12 * HOUR], NOW).today).toBe(0);
    expect(unaskedRoom([], [...started, NOW - 25 * HOUR], NOW).today).toBe(1);
});
