import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import { shiftDay, windowFor } from "./usageChart";
import {
    activityFacts,
    activityGrid,
    breakdownOf,
} from "./usageInsights";

// Pins the readings a plausible implementation would get quietly wrong: shares that don't sum to the whole, a streak
// broken by a today that has barely started, a calendar that slides a day.

const asIs = (provider: string): string => provider;

const row = (over: Partial<UsageRollupRow> = {}): UsageRollupRow => ({
    day: `2026-07-22`,
    provider: `claude`,
    model: `opus-5`,
    harness: `claude-code`,
    turns: 1,
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 300,
    cacheCreationTokens: 20,
    costUsd: 1,
    durationMs: 1_000,
    ...over,
});

// One row a day on each listed day, `costUsd` apiece.
const onDays = (days: readonly string[], costUsd = 1): UsageRollupRow[] => days.map((day) => row({ day, costUsd }));
const run = (from: string, count: number): string[] => Array.from({ length: count }, (_, index) => shiftDay(from, index));

describe(`breakdown`, () => {
    const label = (key: string): string => key;

    it(`ranks by the measure picked, biggest first, its shares summing to the whole`, () => {
        const rows = [
            row({ model: `opus-5`, costUsd: 6, inputTokens: 10, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }),
            row({ model: `haiku`, costUsd: 2, inputTokens: 1_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }),
        ];
        const byCost = breakdownOf(rows, (entry) => entry.model, label, `default`, asIs, `cost`);
        expect(byCost.map((entry) => [entry.label, entry.value, entry.share])).toEqual([
            [`opus-5`, 6, 75],
            [`haiku`, 2, 25],
        ]);
        // The cheap model that moved the most tokens leads once tokens are the measure.
        expect(breakdownOf(rows, (entry) => entry.model, label, `default`, asIs, `tokens`).map((entry) => entry.label)).toEqual([`haiku`, `opus-5`]);
    });

    it(`names the rows with no value for the dimension instead of dropping what they spent`, () => {
        const [entry] = breakdownOf([row({ model: undefined, costUsd: 4 })], (each) => each.model, label, `Provider default`, asIs, `cost`);
        expect(entry).toMatchObject({ key: undefined, label: `Provider default`, value: 4, share: 100 });
    });
});

describe(`activity map`, () => {
    it(`lays the window out a week to a column, padding the first and last weeks with days drawn as nothing`, () => {
        // Wed Jul 22 to Sun Jul 26, 2026: one column, Monday and Tuesday outside the window.
        const grid = activityGrid(onDays([`2026-07-22`, `2026-07-24`]), { from: `2026-07-22`, to: `2026-07-26` }, `cost`);
        expect(grid.weeks).toHaveLength(1);
        expect(grid.weeks[0]!.map((cell) => [cell.day, cell.outside, cell.level])).toEqual([
            [`2026-07-20`, true, 0],
            [`2026-07-21`, true, 0],
            [`2026-07-22`, false, 4],
            [`2026-07-23`, false, 0],
            [`2026-07-24`, false, 4],
            [`2026-07-25`, false, 0],
            [`2026-07-26`, false, 0],
        ]);
    });

    it(`cuts All time to its last year of columns, and says it did`, () => {
        const long = activityGrid(onDays([`2024-03-01`, `2026-07-26`]), { to: `2026-07-26` }, `cost`);
        expect(long.weeks).toHaveLength(53);
        expect(long.clipped).toBe(true);
        expect(long.weeks.at(-1)?.at(-1)?.day).toBe(`2026-07-26`);
        expect(activityGrid(onDays([`2026-07-01`]), { to: `2026-07-26` }, `cost`).clipped).toBe(false);
    });

    it(`is empty rather than a crash over no rows`, () => {
        expect(activityGrid([], { to: `2026-07-26` }, `cost`)).toEqual({ weeks: [], months: [], clipped: false });
    });
});

describe(`activity facts`, () => {
    const window = windowFor(`30d`, `2026-07-26`);

    it(`keeps today's streak alive while today has no turn yet, and breaks it after a whole idle day`, () => {
        // Jul 20 to 25 ran, today (Jul 26) not yet: a six-day streak, not zero.
        expect(activityFacts(onDays(run(`2026-07-20`, 6)), window, `cost`).currentStreak).toBe(6);
        expect(activityFacts(onDays(run(`2026-07-20`, 7)), window, `cost`).currentStreak).toBe(7);
        // Jul 24 idle as well: the streak is over.
        expect(activityFacts(onDays(run(`2026-07-20`, 4)), window, `cost`).currentStreak).toBe(0);
    });

    it(`finds the longest run anywhere in the window`, () => {
        const rows = onDays([...run(`2026-06-27`, 3), ...run(`2026-07-05`, 9), ...run(`2026-07-20`, 2)]);
        expect(activityFacts(rows, window, `cost`).longestStreak).toBe(9);
    });
});
