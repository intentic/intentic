import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import {
    bucketFor,
    cacheHitRate,
    daySpan,
    deltaPercent,
    formatDelta,
    inWindow,
    jobKeyOf,
    jobLabelOf,
    jobSpendIn,
    niceMax,
    previousWindow,
    PROVIDER_SERIES,
    providersIn,
    rankByCost,
    rankedAccent,
    rankedKey,
    providerColor,
    sessionCostsOf,
    shiftDay,
    sparkPoints,
    totalsOf,
    totalTokens,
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

describe(`day arithmetic`, () => {
    it(`shifts across a month boundary in UTC`, () => {
        expect(shiftDay(`2026-08-01`, -1)).toBe(`2026-07-31`);
        expect(shiftDay(`2026-02-28`, 1)).toBe(`2026-03-01`);
    });

    it(`counts a span inclusively: one day is 1`, () => {
        expect(daySpan(`2026-07-20`, `2026-07-20`)).toBe(1);
        expect(daySpan(`2026-07-20`, `2026-07-26`)).toBe(7);
    });
});

describe(`windows`, () => {
    it(`makes a preset span exactly its many days, today included`, () => {
        expect(windowFor(`7d`, `2026-07-26`)).toEqual({ from: `2026-07-20`, to: `2026-07-26` });
        expect(windowFor(`30d`, `2026-07-26`).from).toBe(`2026-06-27`);
    });

    it(`leaves All time unbounded rather than reaching back to a sentinel date`, () => {
        expect(windowFor(`all`, `2026-07-26`)).toEqual({ to: `2026-07-26` });
    });

    it(`puts the previous window immediately before, same length, no overlap`, () => {
        const previous = previousWindow(windowFor(`7d`, `2026-07-26`));
        expect(previous).toEqual({ from: `2026-07-13`, to: `2026-07-19` });
    });

    it(`has no previous window for All time: there is nothing before everything`, () => {
        expect(previousWindow(windowFor(`all`, `2026-07-26`))).toBeUndefined();
    });

    it(`includes BOTH bounds when filtering`, () => {
        const rows = [row({ day: `2026-07-19` }), row({ day: `2026-07-20` }), row({ day: `2026-07-26` }), row({ day: `2026-07-27` })];
        expect(inWindow(rows, windowFor(`7d`, `2026-07-26`)).map((entry) => entry.day)).toEqual([`2026-07-20`, `2026-07-26`]);
    });

    it(`keeps everything up to today when unbounded`, () => {
        const rows = [row({ day: `2020-01-01` }), row({ day: `2026-07-26` })];
        expect(inWindow(rows, windowFor(`all`, `2026-07-26`))).toHaveLength(2);
    });
});

describe(`totals`, () => {
    it(`sums every measure across rows`, () => {
        const totals = totalsOf([row(), row({ costUsd: 2, turns: 3 })]);
        expect(totals).toMatchObject({ costUsd: 3, turns: 4, inputTokens: 200, cacheReadTokens: 600 });
        expect(totalTokens(totals)).toBe(200 + 100 + 600 + 40);
    });

    // A runtime that reports no cost (Codex, Cursor) records a zero that is not a price, so a window holding one has a
    // spend floor, not a total; rows from before the marker carry none and stay exact.
    it(`is a floor once any row holds an unpriced turn, and exact otherwise`, () => {
        expect(totalsOf([row(), row({ costUsd: 2 })]).costKnown).toBe(true);
        expect(totalsOf([row(), row({ costUsd: 0, costKnown: false })]).costKnown).toBe(false);
        expect(totalsOf([]).costKnown).toBe(true);
    });

    it(`is zero, not NaN: over no rows`, () => {
        expect(totalsOf([])).toMatchObject({ costUsd: 0, turns: 0 });
        expect(cacheHitRate(totalsOf([]))).toBeUndefined();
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

describe(`session costs`, () => {
    it(`combines a conversation's rows before taking the mean and the odd median`, () => {
        const rows = [
            row({ conversationId: `a`, costUsd: 1, turns: 10 }),
            row({ conversationId: `a`, costUsd: 2, day: `2026-07-21`, provider: `codex`, model: `gpt`, account: `other`, harness: `codex` }),
            row({ conversationId: `b`, costUsd: 100 }),
            row({ conversationId: `c`, costUsd: 20 }),
        ];
        expect(sessionCostsOf(rows)).toEqual({ count: 3, averageCostUsd: 41, medianCostUsd: 20, costKnown: true });
    });

    it(`averages the two central session totals for an even median, sorted numerically`, () => {
        const rows = [10, 2, 100, 4].map((costUsd, index) => row({ conversationId: String(index), costUsd }));
        expect(sessionCostsOf(rows)).toEqual({ count: 4, averageCostUsd: 29, medianCostUsd: 7, costKnown: true });
    });

    it(`counts a known zero-cost session and gives a lone session its own cost for both figures`, () => {
        expect(sessionCostsOf([row({ conversationId: `free`, costUsd: 0 })])).toEqual({
            count: 1,
            averageCostUsd: 0,
            medianCostUsd: 0,
            costKnown: true,
        });
        expect(sessionCostsOf([row({ conversationId: `only`, costUsd: 5 })])).toEqual({
            count: 1,
            averageCostUsd: 5,
            medianCostUsd: 5,
            costKnown: true,
        });
    });

    it(`excludes main-tree spend and its missing-cost marker from session figures`, () => {
        expect(sessionCostsOf([row({ costUsd: 100, costKnown: false }), row({ conversationId: `a`, costUsd: 2 })])).toEqual({
            count: 1,
            averageCostUsd: 2,
            medianCostUsd: 2,
            costKnown: true,
        });
    });

    it(`has no average or median when there are no identified sessions`, () => {
        const empty = { count: 0, averageCostUsd: undefined, medianCostUsd: undefined, costKnown: true };
        expect(sessionCostsOf([])).toEqual(empty);
        expect(sessionCostsOf([row()])).toEqual(empty);
    });

    it(`keeps sessions with unpriced turns in the distribution and marks the figures as floors`, () => {
        expect(
            sessionCostsOf([
                row({ conversationId: `a`, costUsd: 3 }),
                row({ conversationId: `a`, costUsd: 0, costKnown: false }),
                row({ conversationId: `b`, costUsd: 0, costKnown: false }),
                row({ conversationId: `c`, costUsd: 6 }),
            ]),
        ).toEqual({ count: 3, averageCostUsd: 3, medianCostUsd: 3, costKnown: false });
    });

    it(`uses only the supplied date, provider and conversation scope`, () => {
        const rows = [
            row({ conversationId: `a`, costUsd: 100, day: `2026-07-19` }),
            row({ conversationId: `a`, costUsd: 3 }),
            row({ conversationId: `a`, costUsd: 50, provider: `codex` }),
            row({ conversationId: `b`, costUsd: 9 }),
        ];
        const selected = inWindow(rows, windowFor(`7d`, `2026-07-26`)).filter((entry) => entry.provider === `claude`);
        expect(sessionCostsOf(selected)).toEqual({ count: 2, averageCostUsd: 6, medianCostUsd: 6, costKnown: true });
        expect(sessionCostsOf(selected.filter((entry) => entry.conversationId === `a`))).toEqual({
            count: 1,
            averageCostUsd: 3,
            medianCostUsd: 3,
            costKnown: true,
        });
    });
});

describe(`series identity`, () => {
    it(`assigns a slot by provider identity, in the validated palette order`, () => {
        expect(providerColor(`claude`)).toBe(`var(--color-series-1)`);
        expect(providerColor(`gemini`)).toBe(`var(--color-series-5)`);
    });

    it(`folds an unknown provider into the achromatic tail rather than inventing a sixth hue`, () => {
        expect(providerColor(`some-acp-agent`)).toBe(`var(--color-series-other)`);
    });

    // `@theme static` stops Tailwind from tree-shaking runtime-assembled variable names; without it, only slots
    // whose names appear literally in source would ship.
    it(`declares a colour for every slot, in a block Tailwind cannot tree-shake`, () => {
        const sheet = readFileSync(join(repoRoot(import.meta.url), `_editor/ui/src/styles/semantic-colors.css`), `utf8`);
        const block = sheet.slice(sheet.indexOf(`@theme static`));
        expect(block).not.toBe(``);
        for (const provider of [...PROVIDER_SERIES, `some-acp-agent`]) {
            expect(block).toContain(`${providerColor(provider).slice(4, -1)}:`);
        }
    });

    it(`orders present providers by slot, unknowns last`, () => {
        const rows = [row({ provider: `gemini` }), row({ provider: `zed` }), row({ provider: `claude` }), row({ provider: `acme` })];
        expect(providersIn(rows, asIs)).toEqual([`claude`, `gemini`, `acme`, `zed`]);
    });

    // The ledger is never pruned: a since-deleted local model keeps its own row and, without the fold, its own
    // pill/legend/segment forever.
    it(`draws every locally-run model as one series`, () => {
        const rows = [
            row({ provider: `endpoint/llama-test` }),
            row({ provider: `endpoint/qwen-3-8` }),
            row({ provider: `claude` }),
            row({ provider: `endpoint/qwen-3-8-200k` }),
        ];
        expect(providersIn(rows, folded)).toEqual([`claude`, `local-models`]);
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

    it(`carries every provider as a segment in every column, so the stack order never shifts`, () => {
        const series = usageSeries([row({ day: `2026-07-21`, provider: `codex`, costUsd: 3 })], window, [`claude`, `codex`], asIs);
        expect(series.every((bucket) => bucket.segments.map((segment) => segment.key).join(",") === `claude,codex`)).toBe(true);
        expect(series[1]?.segments).toEqual([
            { key: `claude`, value: 0 },
            { key: `codex`, value: 3 },
        ]);
    });

    it(`sums two folded providers into their shared segment`, () => {
        const rows = [
            row({ day: `2026-07-26`, provider: `endpoint/qwen-3-8`, costUsd: 2 }),
            row({ day: `2026-07-26`, provider: `endpoint/llama-test`, costUsd: 3 }),
        ];
        const series = usageSeries(rows, window, [`local-models`], folded);
        expect(series.at(-1)?.segments).toEqual([{ key: `local-models`, value: 5 }]);
    });

    it(`sums same-day rows of one provider into that column`, () => {
        const series = usageSeries(
            [row({ day: `2026-07-26`, costUsd: 1 }), row({ day: `2026-07-26`, costUsd: 2, model: `sonnet-5` })],
            window,
            [`claude`],
            asIs,
        );
        expect(series.at(-1)?.totals.costUsd).toBe(3);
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

    it(`widens the bucket past a quarter so a column stays a readable mark`, () => {
        expect(bucketFor(92)).toBe(`day`);
        expect(bucketFor(93)).toBe(`week`);
        expect(bucketFor(731)).toBe(`month`);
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

describe(`sparkline`, () => {
    it(`passes a short series through untouched`, () => {
        expect(sparkPoints([3, 1, 4])).toEqual([3, 1, 4]);
    });

    it(`averages a long series down to the point budget`, () => {
        const points = sparkPoints(
            Array.from({ length: 24 }, (_, index) => index),
            12,
        );
        expect(points).toHaveLength(12);
        // Averaged, not sampled: the first pair (0,1) -> 0.5.
        expect(points[0]).toBeCloseTo(0.5);
    });
});

describe(`ranked bars`, () => {
    const label = (key: string): string => key;

    it(`ranks by cost, biggest first`, () => {
        const rows = [row({ model: `opus-5`, costUsd: 3 }), row({ model: `sonnet-5`, costUsd: 9 })];
        expect(rankByCost(rows, (entry) => entry.model, label, `Provider default`, asIs).map((entry) => entry.label)).toEqual([`sonnet-5`, `opus-5`]);
    });

    it(`names rows with no value for the dimension instead of dropping their spend`, () => {
        const ranked = rankByCost([row({ costUsd: 4 })], (entry) => entry.model, label, `Provider default`, asIs);
        expect(ranked).toEqual([{ key: undefined, kind: `unattributed`, label: `Provider default`, value: 4, providers: [`claude`] }]);
        expect(rankedKey(ranked[0]!)).toBe(`unattributed:`);
    });

    it(`slots a bar by its provider, and only when the bar has exactly one`, () => {
        const [single] = rankByCost([row({ model: `opus-5` })], (entry) => entry.model, label, `default`, asIs);
        expect(rankedAccent(single!)).toBe(`1`);

        // A dimension value served by two providers (e.g. a routed model) has no single identity to colour it.
        const rows = [row({ model: `shared` }), row({ model: `shared`, provider: `codex` })];
        const [mixed] = rankByCost(rows, (entry) => entry.model, label, `default`, asIs);
        expect(mixed?.providers).toEqual([`claude`, `codex`]);
        expect(rankedAccent(mixed!)).toBe(`neutral`);

        // Folded to one series, this counts as one identity, unlike a genuinely mixed bar.
        const local = [row({ model: `qwen`, provider: `endpoint/qwen-3-8` }), row({ model: `qwen`, provider: `endpoint/qwen-3-8-200k` })];
        expect(rankByCost(local, (entry) => entry.model, label, `default`, folded)[0]?.providers).toEqual([`local-models`]);
    });

    it(`keeps a dimension value literally named "other" distinct from the fold bucket`, () => {
        const rows = Array.from({ length: 10 }, (_, index) => row({ model: index === 0 ? `other` : `m${index}`, costUsd: 10 - index }));
        const ranked = rankByCost(rows, (entry) => entry.model, label, `default`, asIs, 8);
        expect(ranked[0]).toMatchObject({ key: `other`, kind: `value`, value: 10 });
        expect(ranked.at(-1)).toMatchObject({ key: undefined, kind: `other` });
        expect(new Set(ranked.map(rankedKey)).size).toBe(ranked.length);
    });

    it(`folds the tail into one bucket so the bars still sum to the headline`, () => {
        const rows = Array.from({ length: 12 }, (_, index) => row({ model: `m${index}`, costUsd: 12 - index }));
        const ranked = rankByCost(rows, (entry) => entry.model, label, `default`, asIs, 8);
        expect(ranked).toHaveLength(8);
        expect(ranked.at(-1)).toMatchObject({ label: `5 more`, value: 5 + 4 + 3 + 2 + 1 });
        expect(ranked.reduce((sum, entry) => sum + entry.value, 0)).toBe(totalsOf(rows).costUsd);
    });

    it(`drops a zero-cost dimension rather than drawing an invisible bar`, () => {
        expect(rankByCost([row({ model: `free`, costUsd: 0 })], (entry) => entry.model, label, `default`, asIs)).toEqual([]);
    });
});

describe(`axis and formatting`, () => {
    it(`rounds an axis top to a number a person would say`, () => {
        expect(niceMax(0.4)).toBe(0.5);
        expect(niceMax(47.2)).toBe(50);
        expect(niceMax(230)).toBe(250);
        expect(niceMax(1_100)).toBe(2_000);
    });

    it(`never returns a zero axis top: a flat chart still needs somewhere to draw`, () => {
        expect(niceMax(0)).toBe(1);
        expect(niceMax(-5)).toBe(1);
    });

    it(`signs a delta with a real minus and one decimal only while it is small`, () => {
        expect(formatDelta(18.4)).toBe(`+18%`);
        expect(formatDelta(-4.25)).toBe(`−4.3%`);
        expect(formatDelta(undefined)).toBeUndefined();
    });
});

describe(`cost by job`, () => {
    const name = (job: string): string => ({ "pipeline-fix": `Pipeline fixes`, "commit-message": `Commit messages` })[job] ?? job;

    it(`groups by job and the extension it was spent for, with chats and other work apart`, () => {
        const rows = [
            row({ job: `pipeline-fix`, extension: `intentic.pipelines`, costUsd: 3 }),
            row({ job: `pipeline-fix`, extension: `intentic.pipelines`, costUsd: 1, day: `2026-07-21` }),
            row({ job: `commit-message`, costUsd: 0.5 }),
            row({ extension: `acme.audit`, costUsd: 2 }),
            row({ costUsd: 5 }),
        ];
        const ranked = rankByCost(rows, jobKeyOf, (key) => jobLabelOf(key, name), `Chats and other work`, asIs);
        expect(ranked.map((entry) => [entry.label, entry.value, entry.kind])).toEqual([
            [`Chats and other work`, 5, `unattributed`],
            [`Pipeline fixes · pipelines`, 4, `value`],
            [`audit`, 2, `value`],
            [`Commit messages`, 0.5, `value`],
        ]);
    });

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
    it(`writes a header and one line per row, blank for absent attribution`, () => {
        const lines = usageCsv([row({ account: `work`, model: `opus-5`, conversationId: `agent-1` }), row()]).split(`\n`);
        expect(lines[0]).toBe(
            `day,provider,account,model,harness,agent,job,extension,turns,inputTokens,outputTokens,cacheReadTokens,cacheCreationTokens,costUsd,durationMs`,
        );
        expect(lines[1]).toBe(`2026-07-20,claude,work,opus-5,native,agent-1,,,1,100,50,300,20,1,1000`);
        expect(lines[2]).toBe(`2026-07-20,claude,,,native,,,,1,100,50,300,20,1,1000`);
        const [, job] = usageCsv([row({ job: `pipeline-fix`, extension: `intentic.pipelines` })]).split(`\n`);
        expect(job).toBe(`2026-07-20,claude,,,native,,pipeline-fix,intentic.pipelines,1,100,50,300,20,1,1000`);
    });

    it(`quotes a field containing a comma or a quote, so a model id can't shift every later column`, () => {
        const [, line] = usageCsv([row({ model: `weird,"name"` })]).split(`\n`);
        expect(line).toContain(`"weird,""name"""`);
    });
});
