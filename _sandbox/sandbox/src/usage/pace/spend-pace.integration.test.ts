import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, PLAN_GROUP, windowsOf } from "@intentic/sandbox-contract/models/plan-pools";
import { fileReadingsLog } from "./readings-log.js";
import { createSpendPace, runsOutAt, stepSpend, type WindowPoint, type WindowSpend } from "./spend-pace.js";

// When a window would run dry, from the readings it was seen in. The cases are this sandbox's own of December 2026.

const HOUR_S = 3_600;
const HOUR = HOUR_S * 1000;
const WEEK_S = 7 * 24 * HOUR_S;
const SESSION_S = 5 * HOUR_S;
const T0 = Date.parse("2026-12-21T21:00:00Z");
const RESET = T0 / 1000 + WEEK_S;

// Readings every quarter of an hour over [from, to) hours, use climbing evenly by `perHour` from `start`.
const climb = (from: number, to: number, start: number, perHour: number, resetsAt = RESET): WindowPoint[] =>
    Array.from({ length: Math.round((to - from) * 4) }, (_, index) => ({ at: T0 + (from + index / 4) * HOUR, utilization: start + (index / 4) * perHour, resetsAt }));

const spendOf = (points: readonly WindowPoint[]): WindowSpend => {
    const spend = points.reduce<WindowSpend | undefined>(stepSpend, undefined);
    if (spend === undefined) {
        throw new Error("a spend needs a reading");
    }
    return spend;
};
// Hours from T0 the window runs dry at; undefined where it lasts.
const dryAt = (points: readonly WindowPoint[]): number | undefined => {
    const at = runsOutAt(spendOf(points), WEEK_S);
    return at === undefined ? undefined : (at * 1000 - T0) / HOUR;
};

test("a window spent evenly since it opened runs dry where that line meets the end", () => {
    // 1% an hour: gone 100 hours in, two days and more before its reset.
    expect(dryAt(climb(0, 40, 0, 1))).toBeCloseTo(100, 0);
    // Half of that lasts the week.
    expect(dryAt(climb(0, 40, 0, 0.5))).toBeUndefined();
});

test("a window emptied mid-week is paced from there, not from the day it opened", () => {
    // Three days at rest, then Claude's holiday reset, then 2% an hour for 20 hours: 60 points left last 30 more.
    const emptied = [...climb(0, 77, 98, 0), ...climb(77, 97.25, 0, 2)];
    expect(dryAt(emptied)).toBeCloseTo(127, 0);
});

test("a window first read long after it opened is paced from that reading", () => {
    expect(dryAt(climb(77, 97.25, 0, 2))).toBeCloseTo(127, 0);
});

test("the last hour's burst counts, and settles into the usual pace", () => {
    const steady = climb(0, 40, 0, 1);
    const burst = [...steady, ...climb(40, 41.25, 40, 8)];
    const dry = dryAt(burst) ?? Number.POSITIVE_INFINITY;
    // 50% used at hour 41: sooner than the usual 1% an hour would have it, far later than 8% an hour kept up would.
    expect(dry).toBeLessThan(88);
    expect(dry).toBeGreaterThan(60);
});

test("a new window keeps the pace of the one before it", () => {
    const next = RESET + WEEK_S;
    // Two hours into its week, 2% used. Alone that is too young to say anything of; a week spent at the same 1% an hour
    // already does.
    const opening = climb(168, 170.25, 0, 1, next);
    expect(dryAt(opening)).toBeUndefined();
    expect(dryAt([...climb(68, 168, 0, 1), ...opening])).toBeCloseTo(268, -1);
    // A light week behind it takes the same opening for the burst it is.
    expect(dryAt([...climb(0, 168, 0, 0.3), ...opening])).toBeUndefined();
});

test("no instant is given without a pace, a length or a reset to give it by", () => {
    // Watched for less than a twentieth of the week.
    expect(dryAt(climb(0, 6, 0, 5))).toBeUndefined();
    expect(runsOutAt(spendOf(climb(0, 40, 0, 1)), undefined)).toBeUndefined();
    expect(dryAt(climb(0, 40, 0, 1).map(({ at, utilization }) => ({ at, utilization })))).toBeUndefined();
    // Spent already: its reset is all there is to say. Untouched: nothing to run out.
    expect(dryAt(climb(0, 40, 100, 0))).toBeUndefined();
    expect(dryAt(climb(0, 40, 0, 0))).toBeUndefined();
});

test("a reading no later than the last one changes nothing", () => {
    const spend = spendOf(climb(0, 40, 0, 1));
    expect(stepSpend(spend, { at: spend.at, utilization: 90, resetsAt: RESET })).toBe(spend);
});

describe("the pace of an account's readings", () => {
    let dir = "";
    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), "spend-pace-"));
    });
    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });
    const PLAN = { id: PLAN_GROUP, gates: "all" } as const;
    const reading = (session: number, week: number, minute: number): AccountUsage => ({
        groups: allowanceGroups([
            { group: PLAN, periodSeconds: WEEK_S, utilization: week, resetsAt: RESET },
            { group: PLAN, periodSeconds: SESSION_S, utilization: session, resetsAt: T0 / 1000 + SESSION_S },
        ]),
        measuredAt: T0 + minute * 60_000,
    });
    const dry = (usage: AccountUsage) => Object.fromEntries(windowsOf(usage).map((window) => [window.id, window.runsOutAt]));

    test("each window of a reading says when it runs dry, and a restart picks the pace up from the log", async () => {
        const path = join(dir, "usage-readings.jsonl");
        const pace = createSpendPace(fileReadingsLog(path));
        for (const minute of [0, 15, 30, 45]) {
            await pace.noted("claude", "ada", reading(minute, minute / 15, minute));
        }
        // A point a minute: the session is gone at minute 100. The week has not been watched long enough to say.
        const noted = await pace.noted("claude", "ada", reading(60, 4, 60));
        expect(dry(noted)["plan:5h"]).toBeCloseTo(T0 / 1000 + 100 * 60, -1);
        expect(dry(noted)["plan:7d"]).toBeUndefined();
        expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(5);

        const restarted = createSpendPace(fileReadingsLog(path));
        expect(dry(await restarted.noted("claude", "ada", reading(75, 5, 75)))["plan:5h"]).toBeCloseTo(T0 / 1000 + 100 * 60, -1);
        // Another account's readings say nothing of this one's.
        expect(dry(await restarted.noted("claude", "grace", reading(75, 5, 75)))["plan:5h"]).toBeUndefined();
    });
});
