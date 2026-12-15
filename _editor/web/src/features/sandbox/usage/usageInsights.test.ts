import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import { shiftDay, totalsOf, windowFor } from "./usageChart";
import {
    activityFacts,
    activityGrid,
    activityLevel,
    breakdownOf,
    firstDayOf,
    monthlyAt,
    perTurn,
    spanDaysOf,
    tokenParts,
    weekdayOf,
} from "./usageInsights";

// Pins the readings a plausible implementation would get quietly wrong: shares that don't sum to the whole, a streak
// broken by a today that has barely started, a calendar that starts its weeks on the wrong day or slides a day across
// a timezone, a long ledger drawn as a map nobody can read.

const asIs = (provider: string): string => provider;
const folded = (provider: string): string => (provider.startsWith(`endpoint/`) ? `local-models` : provider);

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

describe(`the window's own span`, () => {
    it(`starts All time at the ledger's first row, and a bounded window at its own first day`, () => {
        const rows = onDays([`2026-07-10`, `2026-07-20`]);
        expect(firstDayOf(rows, { to: `2026-07-26` })).toBe(`2026-07-10`);
        expect(firstDayOf(rows, windowFor(`7d`, `2026-07-26`))).toBe(`2026-07-20`);
        expect(firstDayOf([], { to: `2026-07-26` })).toBeUndefined();
        expect(spanDaysOf(rows, { to: `2026-07-26` })).toBe(17);
        expect(spanDaysOf([], { to: `2026-07-26` })).toBe(0);
    });

    it(`states a daily rate per average month, and nothing over no days`, () => {
        expect(monthlyAt(70, 7)).toBeCloseTo(304.4);
        expect(monthlyAt(70, 0)).toBeUndefined();
    });
});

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

    it(`keeps every entry, with the totals each one's columns read from`, () => {
        const rows = Array.from({ length: 12 }, (_, index) => row({ model: `m${index}`, costUsd: 12 - index, turns: 2 }));
        const entries = breakdownOf(rows, (entry) => entry.model, label, `default`, asIs, `cost`);
        expect(entries).toHaveLength(12);
        expect(entries[0]?.totals).toMatchObject({ costUsd: 12, turns: 2 });
        expect(entries.reduce((sum, entry) => sum + entry.share, 0)).toBeCloseTo(100);
    });

    it(`drops an entry that came to nothing rather than drawing an empty bar`, () => {
        expect(breakdownOf([row({ model: `free`, costUsd: 0 })], (entry) => entry.model, label, `default`, asIs, `cost`)).toEqual([]);
    });

    it(`knows the providers behind an entry, folded the way the chart folds them`, () => {
        const mixed = breakdownOf(
            [row({ model: `shared` }), row({ model: `shared`, provider: `codex` })],
            (entry) => entry.model,
            label,
            `d`,
            asIs,
            `cost`,
        );
        expect(mixed[0]?.providers).toEqual([`claude`, `codex`]);
        const local = [row({ model: `qwen`, provider: `endpoint/qwen-3-8` }), row({ model: `qwen`, provider: `endpoint/qwen-3-8-200k` })];
        expect(breakdownOf(local, (entry) => entry.model, label, `d`, folded, `cost`)[0]?.providers).toEqual([`local-models`]);
    });

    it(`reads what one turn came to, and nothing where no turn ran`, () => {
        expect(perTurn(totalsOf([row({ costUsd: 3, turns: 4 })]), `cost`)).toBeCloseTo(0.75);
        expect(perTurn(totalsOf([row({ turns: 2 })]), `tokens`)).toBe(235);
        expect(perTurn(totalsOf([]), `cost`)).toBeUndefined();
    });
});

describe(`activity map`, () => {
    it(`starts its weeks on Monday, read in UTC whatever zone runs the test`, () => {
        expect(weekdayOf(`2024-01-01`)).toBe(0);
        expect(weekdayOf(`2026-07-26`)).toBe(6);
    });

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

    it(`shades a day by its share of the busiest one, idle days apart`, () => {
        expect([0, 10, 15, 30, 50, 100].map((value) => activityLevel(value, 100))).toEqual([0, 1, 1, 2, 3, 4]);
        expect(activityLevel(5, 0)).toBe(0);
    });

    it(`labels a month over the week its first day falls in`, () => {
        const grid = activityGrid(onDays([`2026-07-10`]), { from: `2026-07-01`, to: `2026-08-31` }, `cost`);
        const columnOf = (day: string): number => grid.weeks.findIndex((week) => week.some((cell) => cell.day === day));
        expect(grid.months.map((month) => month.week)).toEqual([columnOf(`2026-07-01`), columnOf(`2026-08-01`)]);
        expect(grid.months.map((month) => month.label)).toEqual([`Jul`, `Aug`]);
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

    it(`counts active days against the days the window spans`, () => {
        const facts = activityFacts(onDays(run(`2026-07-01`, 10)), window, `cost`);
        expect(facts).toMatchObject({ activeDays: 10, spanDays: 30 });
    });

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

    it(`names the busiest day by the measure picked`, () => {
        const rows = [row({ day: `2026-07-10`, costUsd: 9, inputTokens: 0 }), row({ day: `2026-07-11`, costUsd: 1, inputTokens: 100_000 })];
        expect(activityFacts(rows, window, `cost`).busiest).toEqual({ day: `2026-07-10`, value: 9 });
        expect(activityFacts(rows, window, `tokens`).busiest?.day).toBe(`2026-07-11`);
    });

    it(`names a busiest weekday only once the window holds two of each`, () => {
        // Every Tuesday of July 2026 (the 7th, 14th, 21st) carries the most.
        const rows = [...onDays(run(`2026-06-27`, 30)), ...onDays([`2026-07-07`, `2026-07-14`, `2026-07-21`], 5)];
        expect(activityFacts(rows, window, `cost`).busiestWeekday).toBe(1);
        expect(activityFacts(rows, windowFor(`7d`, `2026-07-26`), `cost`).busiestWeekday).toBeUndefined();
    });

    it(`says nothing over no rows`, () => {
        expect(activityFacts([], { to: `2026-07-26` }, `cost`)).toEqual({
            activeDays: 0,
            spanDays: 0,
            currentStreak: 0,
            longestStreak: 0,
            busiest: undefined,
            busiestWeekday: undefined,
        });
    });
});

describe(`token parts`, () => {
    it(`splits every token by kind, in the order a turn spends them, its shares summing to the whole`, () => {
        const parts = tokenParts(totalsOf([row()]));
        expect(parts.map((part) => [part.kind, part.tokens])).toEqual([
            [`input`, 100],
            [`cacheWrite`, 20],
            [`cacheRead`, 300],
            [`output`, 50],
        ]);
        expect(parts.reduce((sum, part) => sum + part.share, 0)).toBeCloseTo(100);
    });

    it(`is all zero shares, not NaN, over no tokens`, () => {
        expect(tokenParts(totalsOf([])).every((part) => part.share === 0)).toBe(true);
    });
});
