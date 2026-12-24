import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import {
    cacheHitRate,
    deltaPercent,
    inWindow,
    jobSpendIn,
    niceMax,
    previousWindow,
    sessionsOf,
    totalsOf,
    usageCsv,
    usageSeries,
    windowFor,
} from "./usageChart";

// Pins the cases where a plausible implementation would lie: a window dropping its edges, a delta with no
// baseline, ranked bars not summing to the headline, a CSV shifting columns on a comma.

// Two ends of the injected provider fold: `asIs` (none) and `folded` (the tab's own, collapsing local models
// into one series).
const asIs = (provider: string): string => provider;
const folded = (provider: string): string => (provider.startsWith(`endpoint/`) ? `local-models` : provider);

const row = (over: Partial<UsageRollupRow> = {}): UsageRollupRow => ({
    day: `2026-07-20`,
    provider: `claude`,
    harness: `native`,
    turns: 1,
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 300,
    cacheCreationTokens: 20,
    costUsd: 1,
    durationMs: 1_000,
    ...over,
});

describe(`windows`, () => {
    it(`puts the previous window immediately before, same length, no overlap`, () => {
        const previous = previousWindow(windowFor(`7d`, `2026-07-26`));
        expect(previous).toEqual({ from: `2026-07-13`, to: `2026-07-19` });
    });

    it(`includes BOTH bounds when filtering`, () => {
        const rows = [row({ day: `2026-07-19` }), row({ day: `2026-07-20` }), row({ day: `2026-07-26` }), row({ day: `2026-07-27` })];
        expect(inWindow(rows, windowFor(`7d`, `2026-07-26`)).map((entry) => entry.day)).toEqual([`2026-07-20`, `2026-07-26`]);
    });
});

describe(`totals`, () => {
    // A runtime that reports no cost (Codex, Cursor) records a zero that is not a price, so a window holding one has a
    // spend floor, not a total; rows from before the marker carry none and stay exact.
    it(`is a floor once any row holds an unpriced turn, and exact otherwise`, () => {
        expect(totalsOf([row(), row({ costUsd: 2 })]).costKnown).toBe(true);
        expect(totalsOf([row(), row({ costUsd: 0, costKnown: false })]).costKnown).toBe(false);
        expect(totalsOf([]).costKnown).toBe(true);
    });

    it(`rates cache hits against prompt input only, excluding the cost of filling the cache`, () => {
        // 300 read / (300 read + 100 input) = 75%; the 20 creation tokens are excluded from the denominator.
        expect(cacheHitRate(totalsOf([row()]))).toBeCloseTo(75);
    });

    it(`gives no delta without a baseline, and none against zero`, () => {
        expect(deltaPercent(10, undefined)).toBeUndefined();
        expect(deltaPercent(10, 0)).toBeUndefined();
        expect(deltaPercent(12, 10)).toBeCloseTo(20);
        expect(deltaPercent(8, 10)).toBeCloseTo(-20);
    });
});

describe(`sessions`, () => {
    it(`combines a conversation's rows before taking the mean and the odd median`, () => {
        const rows = [
            row({ conversationId: `a`, costUsd: 1, turns: 10 }),
            row({ conversationId: `a`, costUsd: 2, day: `2026-07-21`, provider: `codex`, model: `gpt`, account: `other`, harness: `codex` }),
            row({ conversationId: `b`, costUsd: 100 }),
            row({ conversationId: `c`, costUsd: 20 }),
        ];
        expect(sessionsOf(rows)).toEqual({ count: 3, average: 41, median: 20, known: true });
    });

    it(`averages the two central session totals for an even median, sorted numerically`, () => {
        const rows = [10, 2, 100, 4].map((costUsd, index) => row({ conversationId: String(index), costUsd }));
        expect(sessionsOf(rows)).toEqual({ count: 4, average: 29, median: 7, known: true });
    });

    it(`excludes main-tree spend and its missing-cost marker from session figures`, () => {
        expect(sessionsOf([row({ costUsd: 100, costKnown: false }), row({ conversationId: `a`, costUsd: 2 })])).toEqual({
            count: 1,
            average: 2,
            median: 2,
            known: true,
        });
    });

    it(`has no average or median when there are no identified sessions`, () => {
        const empty = { count: 0, average: undefined, median: undefined, known: true };
        expect(sessionsOf([])).toEqual(empty);
        expect(sessionsOf([row()])).toEqual(empty);
    });

    it(`keeps sessions with unpriced turns in the distribution and marks the figures as floors`, () => {
        expect(
            sessionsOf([
                row({ conversationId: `a`, costUsd: 3 }),
                row({ conversationId: `a`, costUsd: 0, costKnown: false }),
                row({ conversationId: `b`, costUsd: 0, costKnown: false }),
                row({ conversationId: `c`, costUsd: 6 }),
            ]),
        ).toEqual({ count: 3, average: 3, median: 3, known: false });
    });
});

describe(`usage series`, () => {
    const window = windowFor(`7d`, `2026-07-26`);

    it(`zero-fills idle days so a gap in spend is visible as a gap`, () => {
        const series = usageSeries([row({ day: `2026-07-22`, costUsd: 5 })], window, [`claude`], asIs);
        expect(series).toHaveLength(7);
        expect(series.map((bucket) => bucket.totals.costUsd)).toEqual([0, 0, 5, 0, 0, 0, 0]);
        expect(series[0]?.start).toBe(`2026-07-20`);
    });

    it(`sums two folded providers into their shared segment`, () => {
        const rows = [
            row({ day: `2026-07-26`, provider: `endpoint/qwen-3-8`, costUsd: 2 }),
            row({ day: `2026-07-26`, provider: `endpoint/llama-test`, costUsd: 3 }),
        ];
        const series = usageSeries(rows, window, [`local-models`], folded);
        expect(series.at(-1)?.segments).toEqual([{ key: `local-models`, value: 5 }]);
    });

    it(`spans the data itself when the window is unbounded`, () => {
        const series = usageSeries([row({ day: `2026-07-24` }), row({ day: `2026-07-26` })], { to: `2026-07-26` }, [`claude`], asIs);
        expect(series.map((bucket) => bucket.start)).toEqual([`2026-07-24`, `2026-07-25`, `2026-07-26`]);
    });

    it(`is empty rather than a crash when an unbounded window has no rows at all`, () => {
        expect(usageSeries([], { to: `2026-07-26` }, [], asIs)).toEqual([]);
    });

    it(`ignores a row outside the window instead of stretching the axis to reach it`, () => {
        const series = usageSeries([row({ day: `2026-01-01`, costUsd: 99 })], window, [`claude`], asIs);
        expect(series).toHaveLength(7);
        expect(series.reduce((sum, bucket) => sum + bucket.totals.costUsd, 0)).toBe(0);
    });

    it(`anchors weekly buckets so the newest one ends on the window's last day`, () => {
        const long = { from: `2026-01-01`, to: `2026-07-26` };
        const series = usageSeries([row({ day: `2026-07-26`, costUsd: 4 }), row({ day: `2026-07-20`, costUsd: 1 })], long, [`claude`], asIs);
        // Jul 20 and Jul 26 both fall in the final week bucket (Jul 20-26), the one ending on `to`.
        expect(series.at(-1)).toMatchObject({ start: `2026-07-20`, totals: { costUsd: 5 } });
        expect(series.every((bucket) => bucket.start <= long.to)).toBe(true);
    });

    it(`buckets by calendar month over multi-year spans`, () => {
        const series = usageSeries([row({ day: `2024-03-15`, costUsd: 2 })], { from: `2024-01-01`, to: `2026-07-26` }, [`claude`], asIs);
        const march = series.find((bucket) => bucket.start === `2024-03-01`);
        expect(march).toMatchObject({ totals: { costUsd: 2 }, label: `Mar 2024` });
    });
});

describe(`axis and formatting`, () => {
    it(`never returns a zero axis top: a flat chart still needs somewhere to draw`, () => {
        expect(niceMax(0)).toBe(1);
        expect(niceMax(-5)).toBe(1);
    });
});

describe(`cost by job`, () => {
    it(`sums one job over a window, a lower bound once a turn was unpriced, and nothing for a job that never ran`, () => {
        const rows = [
            row({ job: `loop-iteration`, turns: 3, costUsd: 1, day: `2026-07-13` }),
            row({ job: `loop-iteration`, turns: 2, costUsd: 0.5, day: `2026-07-20` }),
            row({ job: `loop-iteration`, extension: `acme.loops`, turns: 1, costUsd: 0, costKnown: false, day: `2026-07-20` }),
            row({ job: `commit-message`, costUsd: 9 }),
        ];
        const week = windowFor(`7d`, `2026-07-20`);
        expect(jobSpendIn(rows, `loop-iteration`, week)).toMatchObject({ turns: 3, costUsd: 0.5, costKnown: false });
        expect(jobSpendIn(rows, `session-title`, week)).toBeUndefined();
    });
});

describe(`csv export`, () => {
    it(`quotes a field containing a comma or a quote, so a model id can't shift every later column`, () => {
        const [, line] = usageCsv([row({ model: `weird,"name"` })]).split(`\n`);
        expect(line).toContain(`"weird,""name"""`);
    });
});
