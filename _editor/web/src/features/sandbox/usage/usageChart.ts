import type { FigureAccent } from "@intentic/ui/markdown";
import type { BarItem } from "@intentic/ui";
import { seriesColor } from "@intentic/ui/series";
import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import { utcDayOf } from "@intentic/sandbox-contract/time";
import { activeLocale, t } from "@intentic/ui/i18n";
import { formatMoney, formatPercent } from "@intentic/ui/format";

// Every number and mark on the Usage tab, as pure functions over the daemon's rollup rows; the screen only binds.
// Same split as toolPresentation.ts, so a money readout's arithmetic is testable without mounting a component.

const DAY_MS = 86_400_000;
// `T00:00:00Z` is load-bearing: `Date.parse("2026-09-20")` is UTC midnight by spec, but the same string through a
// `new Date()` path is not, and one accidental round-trip through the reader's zone slides every bar a day west.
const dayToMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const msToDay = (ms: number): string => utcDayOf(ms);

// UTC day of an instant, matching the daemon's own row-stamping bucket (usage-store.ts). Both ends of this window are
// UTC on purpose — a money log must not re-bucket when somebody changes a setting — and the tab says so on screen,
// because "today" quietly meaning a different day than the reader's is exactly the kind of thing nobody reports.
export const todayUtc = (now: number = Date.now()): string => msToDay(now);
export const shiftDay = (day: string, days: number): string => msToDay(dayToMs(day) + days * DAY_MS);
// Inclusive day count: a from/to pair covering one day is 1, not 0.
export const daySpan = (from: string, to: string): number => Math.round((dayToMs(to) - dayToMs(from)) / DAY_MS) + 1;

// the window

export type RangePreset = "7d" | "30d" | "90d" | "all";
// Mutable by design: <SegmentedControl> takes its options array as-is.
export const rangePresets = (): { label: string; value: RangePreset }[] => [
    { label: t(`sandbox.usageChart.n7Days`), value: `7d` },
    { label: t(`sandbox.words.n30Days`), value: `30d` },
    { label: t(`sandbox.words.n90Days`), value: `90d` },
    { label: t(`sandbox.words.allTime`), value: `all` },
];

// Inclusive UTC range. Absent `from` means unbounded (All time), not a sentinel date: the two read differently
// once compared.
export interface DayWindow {
    readonly from?: string;
    readonly to: string;
}

const PRESET_DAYS: Record<Exclude<RangePreset, "all">, number> = { "7d": 7, "30d": 30, "90d": 90 };

export const windowFor = (preset: RangePreset, today: string): DayWindow =>
    preset === `all` ? { to: today } : { from: shiftDay(today, -(PRESET_DAYS[preset] - 1)), to: today };

// Equal-length window just before this one, for deltas; undefined for All time (no baseline to compare).
export const previousWindow = (window: DayWindow): DayWindow | undefined => {
    if (window.from === undefined) {
        return undefined;
    }
    const days = daySpan(window.from, window.to);
    return { from: shiftDay(window.from, -days), to: shiftDay(window.from, -1) };
};

export const inWindow = (rows: readonly UsageRollupRow[], window: DayWindow): UsageRollupRow[] =>
    rows.filter((row) => (window.from === undefined || row.day >= window.from) && row.day <= window.to);

// totals

export interface UsageTotals {
    readonly costUsd: number;
    // False once any row includes a turn its runtime did not price (UsageRollupRow.costKnown): the sum is then a floor.
    readonly costKnown: boolean;
    readonly turns: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadTokens: number;
    readonly cacheCreationTokens: number;
    readonly durationMs: number;
}

const EMPTY_TOTALS: UsageTotals = {
    costUsd: 0,
    costKnown: true,
    turns: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    durationMs: 0,
};

export const totalsOf = (rows: readonly UsageRollupRow[]): UsageTotals =>
    rows.reduce<UsageTotals>(
        (sum, row) => ({
            costUsd: sum.costUsd + row.costUsd,
            costKnown: sum.costKnown && row.costKnown !== false,
            turns: sum.turns + row.turns,
            inputTokens: sum.inputTokens + row.inputTokens,
            outputTokens: sum.outputTokens + row.outputTokens,
            cacheReadTokens: sum.cacheReadTokens + row.cacheReadTokens,
            cacheCreationTokens: sum.cacheCreationTokens + row.cacheCreationTokens,
            durationMs: sum.durationMs + row.durationMs,
        }),
        EMPTY_TOTALS,
    );

export interface SessionCosts {
    readonly count: number;
    readonly averageCostUsd: number | undefined;
    readonly medianCostUsd: number | undefined;
    readonly costKnown: boolean;
}

// One session is one conversation, even across days, models, accounts and runtimes. Call with the filtered rows:
// these are costs within the selected window, not lifetime totals. Main-tree rows cannot identify a session.
export const sessionCostsOf = (rows: readonly UsageRollupRow[]): SessionCosts => {
    const costs = new Map<string, number>();
    let costKnown = true;
    for (const row of rows) {
        if (row.conversationId === undefined) {
            continue;
        }
        costs.set(row.conversationId, (costs.get(row.conversationId) ?? 0) + row.costUsd);
        costKnown = costKnown && row.costKnown !== false;
    }
    const sorted = [...costs.values()].toSorted((left, right) => left - right);
    const count = sorted.length;
    const middle = Math.floor(count / 2);
    return {
        count,
        averageCostUsd: count === 0 ? undefined : sorted.reduce((sum, cost) => sum + cost, 0) / count,
        medianCostUsd: count === 0 ? undefined : count % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!,
        // Replacing an unpriced cost with its eventual price can only raise either statistic, so both are floors.
        costKnown,
    };
};

// Every token the request carried, cached or not, the "18.4M tokens" headline.
export const totalTokens = (totals: UsageTotals): number =>
    totals.inputTokens + totals.outputTokens + totals.cacheReadTokens + totals.cacheCreationTokens;

// Prefix-cache hit over prompt input (creation excluded); undefined when idle, not a false 0%.
export const cacheHitRate = (totals: UsageTotals): number | undefined => {
    const lookups = totals.cacheReadTokens + totals.inputTokens;
    return lookups === 0 ? undefined : (100 * totals.cacheReadTokens) / lookups;
};

// Signed % change vs. previous window; undefined with no or zero baseline (not a false +Inf%).
export const deltaPercent = (current: number, previous: number | undefined): number | undefined =>
    previous === undefined || previous === 0 ? undefined : (100 * (current - previous)) / previous;

// series identity

// Slot order is the validated palette order (primitive-colors.css): colorblind checks measure adjacent pairs, so
// reordering (e.g. swapping kimi/grok) fails them. An unlisted provider takes the achromatic tail slot, not a new hue.
export const PROVIDER_SERIES = [`claude`, `codex`, `kimi`, `grok`, `gemini`] as const;

// Colour follows the provider's identity, not its rank in the current filter, so hiding one can't repaint
// survivors. Named apart from the design system's own `seriesColor` (which owns slot -> CSS var); this owns provider ->
// slot only.
const providerAccent = (key: string): FigureAccent => {
    const slot = PROVIDER_SERIES.indexOf(key as (typeof PROVIDER_SERIES)[number]);
    return slot === -1 ? `neutral` : (String(slot + 1) as FigureAccent);
};

export const providerColor = (key: string): string => seriesColor(providerAccent(key));

// Which series a row belongs to, injected rather than read here: this module stays a pure function over rows,
// with no access to the live capability list. The tab passes `providerGroup` (providerCatalog.ts, same fold as the
// model picker); tests pass identity or whatever fold they assert.
export type ProviderGroup = (provider: string) => string;

// Series present, slot-ordered (unknowns last, alphabetical); drives the pills, stack and legend alike.
export const providersIn = (rows: readonly UsageRollupRow[], groupOf: ProviderGroup): string[] => {
    const present = new Set(rows.map((row) => groupOf(row.provider)));
    const known = PROVIDER_SERIES.filter((provider) => present.has(provider));
    const unknown = [...present].filter((provider) => !PROVIDER_SERIES.includes(provider as (typeof PROVIDER_SERIES)[number])).toSorted();
    return [...known, ...unknown];
};

// the time series

// Bucket widens past a quarter (365 daily columns would smear) so each column stays a readable mark.
export type Bucket = "day" | "week" | "month";
export const bucketFor = (days: number): Bucket => (days <= 92 ? `day` : days <= 730 ? `week` : `month`);

export interface SpendBucket {
    // The bucket's first day (YYYY-MM-DD), its identity and sort key.
    readonly start: string;
    readonly label: string;
    // Every measure for the bucket, so columns and stat-tile trends share one pass and can't disagree.
    readonly totals: UsageTotals;
    // Cost by provider, slot-ordered; zero-value segments kept so the stack's colour order matches every column.
    readonly segments: readonly { readonly key: string; readonly value: number }[];
}

// Month names in the reader's language ("Mar 2024", "mar 2024"), read as a UTC calendar day so no timezone shifts it.
const utcDay = (day: string): number => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)) || 1);
const utcDate = (day: string, options: Intl.DateTimeFormatOptions): string => {
    // allow(format-tiers): the kit's dates are in the viewer's zone, which would move a UTC rollup day; this one is built
    // per call from activeLocale, so a language change still reaches it.
    const format = new Intl.DateTimeFormat(activeLocale.value, { ...options, timeZone: `UTC` });
    return format.format(utcDay(day));
};
const monthLabel = (day: string): string => utcDate(day, { month: `short`, year: `numeric` });
const dayLabel = (day: string): string => utcDate(day, { month: `short`, day: `numeric` });

// Days anchor to themselves; weeks grid back from the window's last day; months to the 1st.
const bucketStart = (day: string, bucket: Bucket, window: { from: string; to: string }): string => {
    if (bucket === `day`) {
        return day;
    }
    if (bucket === `month`) {
        return `${day.slice(0, 7)}-01`;
    }
    const offset = Math.floor((dayToMs(window.to) - dayToMs(day)) / DAY_MS);
    return shiftDay(window.to, -(offset - (offset % 7)) - 6);
};

// Zero-filled: an idle period is a gap, not a missing column. Absent `window.from` spans the data itself.
export const usageSeries = (
    rows: readonly UsageRollupRow[],
    window: DayWindow,
    providers: readonly string[],
    groupOf: ProviderGroup,
): SpendBucket[] => {
    const from = window.from ?? rows.map((row) => row.day).toSorted()[0];
    if (from === undefined || from > window.to) {
        return [];
    }
    const bounded = { from, to: window.to };
    const bucket = bucketFor(daySpan(from, window.to));

    // Every bucket in range first, so empty ones exist before any row is folded in.
    const buckets = new Map<string, UsageRollupRow[]>();
    for (let day = from; day <= window.to; day = shiftDay(day, 1)) {
        const start = bucketStart(day, bucket, bounded);
        if (!buckets.has(start)) {
            buckets.set(start, []);
        }
    }
    for (const row of rows) {
        buckets.get(bucketStart(row.day, bucket, bounded))?.push(row);
    }

    return [...buckets.entries()]
        .toSorted(([left], [right]) => left.localeCompare(right))
        .map(([start, bucketRows]) => ({
            start,
            label: bucket === `month` ? monthLabel(start) : dayLabel(start),
            totals: totalsOf(bucketRows),
            segments: providers.map((key) => ({
                key,
                value: bucketRows.reduce((sum, row) => (groupOf(row.provider) === key ? sum + row.costUsd : sum), 0),
            })),
        }));
};

// Down-samples to a shape cue, not a plot; averages (not max) so a spike doesn't read as a plateau.
export const sparkPoints = (values: readonly number[], count = 12): number[] => {
    if (values.length <= count) {
        return [...values];
    }
    const size = values.length / count;
    return Array.from({ length: count }, (_, index) => {
        const slice = values.slice(Math.floor(index * size), Math.floor((index + 1) * size));
        return slice.reduce((sum, value) => sum + value, 0) / Math.max(1, slice.length);
    });
};

// ranked bars

// `kind`, not a sentinel key, so an entity actually named "other" can't collide with the fold bucket.
// `unattributed` covers rows with no value for this dimension; kept, not dropped, since that spend is real.
export interface RankedEntry {
    readonly key: string | undefined;
    readonly kind: "value" | "unattributed" | "other";
    readonly label: string;
    readonly value: number;
    // Distinct providers behind this bar; exactly one colours it, more than one falls back to achromatic.
    readonly providers: readonly string[];
}

// A stable, collision-free v-for key, the kind disambiguates, so no reserved string is needed.
export const rankedKey = (entry: RankedEntry): string => `${entry.kind}:${entry.key ?? ``}`;

// Cost by dimension, biggest first, tail folded so a reader sees how much was folded in.
export const rankByCost = (
    rows: readonly UsageRollupRow[],
    keyOf: (row: UsageRollupRow) => string | undefined,
    labelOf: (key: string) => string,
    unattributedLabel: string,
    groupOf: ProviderGroup,
    limit = 8,
): RankedEntry[] => {
    const totals = new Map<string | undefined, { value: number; providers: Set<string> }>();
    for (const row of rows) {
        const key = keyOf(row);
        const current = totals.get(key) ?? { value: 0, providers: new Set<string>() };
        current.value += row.costUsd;
        current.providers.add(groupOf(row.provider));
        totals.set(key, current);
    }
    const ranked = [...totals.entries()]
        .map(([key, { value, providers }]): RankedEntry => ({
            key,
            kind: key === undefined ? `unattributed` : `value`,
            label: key === undefined ? unattributedLabel : labelOf(key),
            value,
            providers: [...providers],
        }))
        .filter((entry) => entry.value > 0)
        .toSorted((left, right) => right.value - left.value);
    if (ranked.length <= limit) {
        return ranked;
    }
    const tail = ranked.slice(limit - 1);
    return [
        ...ranked.slice(0, limit - 1),
        {
            key: undefined,
            kind: `other`,
            label: t(`sandbox.words.more`, { count: tail.length }),
            value: tail.reduce((sum, entry) => sum + entry.value, 0),
            // The fold mixes providers by construction, so it takes the achromatic slot.
            providers: [],
        },
    ];
};

// Palette slot, not a colour (`<BarChart>` owns slot->var): the provider's if singular, else achromatic.
export const rankedAccent = (entry: RankedEntry): FigureAccent => (entry.providers.length === 1 ? providerAccent(entry.providers[0]!) : `neutral`);

// Money formatting, muted fold/unattributed styling, and the key all live here, not in the chart.
export const rankedBars = (entries: readonly RankedEntry[]): BarItem[] =>
    entries.map((entry) => ({
        label: entry.label,
        value: entry.value,
        display: formatMoney(entry.value),
        accent: rankedAccent(entry),
        key: rankedKey(entry),
        muted: entry.kind !== `value`,
    }));

// by job

// What a row was spent on: its job and the extension it was spent for, as one key, JSON of the pair rather than a join,
// since a job's id is whatever an extension declares. Undefined for a person's chat and other work no job ran: the bar
// the screen names apart.
export const jobKeyOf = (row: Pick<UsageRollupRow, "job" | "extension">): string | undefined =>
    row.job === undefined && row.extension === undefined ? undefined : JSON.stringify([row.job ?? null, row.extension ?? null]);

// An extension is named the way its tile names a built-in one: its manifest name, the part of its id after the publisher.
const extensionName = (id: string): string => id.slice(id.indexOf(`.`) + 1);

// The bar's label: the job in the page's words (`jobName`, injected like `groupOf`, since this module never reads the
// served job list), then the extension it was spent for. An extension's conversation run on no job is the extension alone.
export const jobLabelOf = (key: string, jobName: (job: string) => string): string => {
    // SAFETY: a key here is only ever jobKeyOf's, the JSON of a pair each a string or null.
    const [job, extension] = JSON.parse(key) as [string | null, string | null];
    return [job === null ? undefined : jobName(job), extension === null ? undefined : extensionName(extension)]
        .filter((part) => part !== undefined)
        .join(` · `);
};

// One job's spend over a window, whichever extension it was spent for; undefined when it ran none, so a job that never
// ran says nothing rather than a row of zeros.
export const jobSpendIn = (rows: readonly UsageRollupRow[], job: string, window: DayWindow): UsageTotals | undefined => {
    const ran = inWindow(rows, window).filter((row) => row.job === job);
    return ran.length === 0 ? undefined : totalsOf(ran);
};

// axis

// Rounds up to a clean top (1/2/2.5/5 x10^n); zero data still yields a positive top to draw against.
export const niceMax = (max: number): number => {
    if (max <= 0) {
        return 1;
    }
    const magnitude = 10 ** Math.floor(Math.log10(max));
    const normalized = max / magnitude;
    const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
    return step * magnitude;
};

// formatting

// A change against the previous window, signed: "+18%", "−4.3%" (a true minus), the percentage the kit's.
export const formatDelta = (value: number | undefined): string | undefined =>
    value === undefined ? undefined : `${value >= 0 ? `+` : `−`}${formatPercent(Math.abs(value))}`;

// export

const CSV_COLUMNS = [
    `day`,
    `provider`,
    `account`,
    `model`,
    `harness`,
    `agent`,
    `job`,
    `extension`,
    `turns`,
    `inputTokens`,
    `outputTokens`,
    `cacheReadTokens`,
    `cacheCreationTokens`,
    `costUsd`,
    `durationMs`,
] as const;

// RFC-4180 quoting: wraps only fields with a delimiter, quote or newline (ids are user data, not comma-free).
const csvField = (value: string | number | undefined): string => {
    const text = value === undefined ? `` : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replaceAll(`"`, `""`)}"` : text;
};

// Exports exactly what the screen shows, filters included; more than the view would be its own kind of lie.
export const usageCsv = (rows: readonly UsageRollupRow[]): string =>
    [
        CSV_COLUMNS.join(`,`),
        ...rows.map((row) =>
            [
                row.day,
                row.provider,
                row.account,
                row.model,
                row.harness,
                row.conversationId,
                row.job,
                row.extension,
                row.turns,
                row.inputTokens,
                row.outputTokens,
                row.cacheReadTokens,
                row.cacheCreationTokens,
                row.costUsd,
                row.durationMs,
            ]
                .map(csvField)
                .join(`,`),
        ),
    ].join(`\n`);
