import { ciFixConversationId, fixAttemptId } from "../../ids/conversation-ids.js";
import type { AgentSummary } from "../../schemas/agents.js";
import { type AutoFixRoom, autoFixPicks, autoFixRoom, jobOnLadder } from "./auto-fix.js";

const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const NOW = 1_800_000_000_000;
const HOUR = 60 * 60_000;

const agent = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
    id,
    status: `running`,
    provider: `claude`,
    harness: `native`,
    attention: { ...NO_ATTENTION },
    updatedAt: 1_000,
    ...over,
});

const base = (run: number): string => ciFixConversationId(`web`, run);
// Each a minute newer than the one before, all of them from the last hour.
const candidate = (run: number, since = NOW - HOUR + run * 60_000): { base: string; since: number; of: number } => ({ base: base(run), since, of: run });
const room = (over: Partial<AutoFixRoom> = {}): AutoFixRoom => ({ roster: [], archivedIds: [], mine: (id) => id.startsWith(`fix-`), started: [], now: NOW, ...over });

test("a job is on the ladder only while it is served, its extension is on and a setup holds it", () => {
    const roles = [
        { id: `forge-fix`, enabled: true, on: `high` },
        { id: `pipeline-fix`, enabled: true },
        { id: `product-health-fix`, enabled: false, on: `high` },
    ];
    expect(jobOnLadder(roles, `forge-fix`)).toBe(true);
    // Not assigned: it waits for a press.
    expect(jobOnLadder(roles, `pipeline-fix`)).toBe(false);
    expect(jobOnLadder(roles, `product-health-fix`)).toBe(false);
    expect(jobOnLadder(roles, `nobody-declares-it`)).toBe(false);
});

test("the newest untried findings start first, as many as may run at once", () => {
    expect(autoFixPicks([candidate(1), candidate(2), candidate(3), candidate(4)], room())).toEqual([4, 3, 2]);
});

// Once per finding: a fix that failed hands the finding to the reader instead of being started again.
test("a finding any attempt was ever made at is never started again, whatever became of the attempt", () => {
    const roster = [agent(base(1), { status: `error` }), agent(fixAttemptId(base(2), 2), { status: `landed` })];
    expect(autoFixPicks([candidate(1), candidate(2), candidate(3), candidate(4)], room({ roster, archivedIds: [base(3)] }))).toEqual([4]);
});

test("agents of the source working or waiting on an allowance take the room; parked and ended ones do not", () => {
    const roster = [
        agent(base(11)),
        agent(base(12), { status: `awaiting`, attention: { ...NO_ATTENTION, question: true } }),
        agent(base(13), { status: `error` }),
        // Somebody else's conversation, however busy.
        agent(`quiet-otter-x1`),
    ];
    expect(autoFixRoom(room({ roster }))).toBe(2);
    expect(autoFixPicks([candidate(1), candidate(2), candidate(3)], room({ roster }))).toEqual([3, 2]);
});

test("a day's starts are capped, and a start older than a day no longer counts", () => {
    const started = Array.from({ length: 11 }, (_, index) => NOW - index * HOUR);
    expect(autoFixRoom(room({ started }))).toBe(1);
    expect(autoFixRoom(room({ started: [...started, NOW - 12 * HOUR] }))).toBe(0);
    expect(autoFixRoom(room({ started: [...started, NOW - 25 * HOUR] }))).toBe(1);
    expect(autoFixPicks([candidate(1)], room({ started: [...started, NOW - 12 * HOUR] }))).toEqual([]);
});

// The day the job goes on the ladder must not start an agent on every issue open for a year.
test("a finding that last moved more than three days ago is left for a press", () => {
    const stale = candidate(1, NOW - 4 * 24 * HOUR);
    expect(autoFixPicks([stale, candidate(2)], room())).toEqual([2]);
    // Moved again since: fresh now.
    expect(autoFixPicks([{ ...stale, since: NOW - HOUR }], room())).toEqual([1]);
});

test("the caller's own limits replace the defaults", () => {
    expect(autoFixPicks([candidate(1), candidate(2)], room(), { atOnce: 1, perDay: 5, freshFor: 24 * HOUR })).toEqual([2]);
});
