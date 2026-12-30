import type { FigureAccent } from "@intentic/ui/markdown";
import { seriesColor } from "@intentic/ui/series";
import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import { utcDayOf } from "@intentic/sandbox-contract/time";
import { activeLocale, t } from "@intentic/ui/i18n";
import { formatCompact, formatMoney, formatPercent } from "@intentic/ui/format";
import { computed } from "vue";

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

export interface SessionStats {
    readonly count: number;
    readonly average: number | undefined;
    readonly median: number | undefined;
    // False once a session's cost includes an unpriced turn: both statistics are then floors. Always true for tokens.
    readonly known: boolean;
}

// One session is one conversation, even across days, models, accounts and runtimes. Call with the filtered rows:
// these are within the selected window, not lifetime totals. Main-tree rows cannot identify a session.
export const sessionsOf = (rows: readonly UsageRollupRow[], measure: UsageMeasure = `cost`): SessionStats => {
    const sessions = Map.groupBy(
        rows.filter((row) => row.conversationId !== undefined),
        (row) => row.conversationId,
    );
    const totals = [...sessions.values()].map(totalsOf);
    const sorted = totals.map((total) => measureOf(total, measure)).toSorted((left, right) => left - right);
    const count = sorted.length;
    const middle = Math.floor(count / 2);
    return {
        count,
        average: count === 0 ? undefined : sorted.reduce((sum, value) => sum + value, 0) / count,
        median: count === 0 ? undefined : count % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!,
        // Replacing an unpriced cost with its eventual price can only raise either statistic, so both are floors.
        known: measure === `tokens` || totals.every((total) => total.costKnown),
    };
};

// Every token the request carried, cached or not, the "18.4M tokens" headline.
export const totalTokens = (totals: UsageTotals): number =>
    totals.inputTokens + totals.outputTokens + totals.cacheReadTokens + totals.cacheCreationTokens;

// What the chart, the breakdown and the activity map count: dollars at API rates, or every token the requests carried.
// Turns are always on screen as a figure of their own, so they are not a third choice.
export type UsageMeasure = "cost" | "tokens";

export const measureOf = (totals: UsageTotals, measure: UsageMeasure): number => (measure === `cost` ? totals.costUsd : totalTokens(totals));

// A measure's figure: dollars as money, tokens compact ("18.4M"). The floor's "≥" is the caller's, since only it knows.
export const formatMeasure = (value: number, measure: UsageMeasure, { compact = false }: { compact?: boolean } = {}): string =>
    measure === `cost` ? formatMoney(value, { compact }) : formatCompact(value);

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
const PROVIDER_SERIES = [`claude`, `codex`, `kimi`, `grok`, `gemini`] as const;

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
const bucketFor = (days: number): Bucket => (days <= 92 ? `day` : days <= 730 ? `week` : `month`);

export interface SpendBucket {
    // The bucket's first day (YYYY-MM-DD), its identity and sort key.
    readonly start: string;
    readonly bucket: Bucket;
    readonly label: string;
    // Every measure for the bucket, so columns and stat-tile trends share one pass and can't disagree.
    readonly totals: UsageTotals;
    // What was folded into it, for a figure no total holds (its sessions).
    readonly rows: readonly UsageRollupRow[];
    // The measure by provider, slot-ordered; zero-value segments kept so the stack's colour order matches every column.
    readonly segments: readonly { readonly key: string; readonly value: number }[];
}

// Month names in the reader's language ("Mar 2024", "mar 2024"), read as a UTC calendar day so no timezone shifts it.
const utcDay = (day: string): number => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)) || 1);
// Kept by their options and dropped with activeLocale, so a language change still reaches them. A year's chart asks for
// hundreds of labels at once, and building the format costs a hundred times what writing one does.
const utcFormats = computed(() => ({ locale: activeLocale.value, built: new Map<string, Intl.DateTimeFormat>() }));
const utcDate = (day: string, options: Intl.DateTimeFormatOptions): string => {
    const { locale, built } = utcFormats.value;
    const key = JSON.stringify(options);
    // allow(format-tiers): the kit's dates are in the viewer's zone, which would move a UTC rollup day.
    const format = built.get(key) ?? new Intl.DateTimeFormat(locale, { ...options, timeZone: `UTC` });
    built.set(key, format);
    return format.format(utcDay(day));
};
const monthLabel = (day: string): string => utcDate(day, { month: `short`, year: `numeric` });
const dayLabel = (day: string): string => utcDate(day, { month: `short`, day: `numeric` });
// "Tue, Dec 9": a day singled out (the chart's pinned column, the busiest day), where the weekday is part of the story.
export const weekdayDayLabel = (day: string): string => utcDate(day, { weekday: `short`, month: `short`, day: `numeric` });
export const monthShortLabel = (day: string): string => utcDate(day, { month: `short` });
// The weekday's own name, Monday-first index (0 = Monday), from a known Monday so no zone can move it.
export const weekdayName = (index: number, width: "long" | "short" | "narrow" = `long`): string =>
    utcDate(shiftDay(`2024-01-01`, index), { weekday: width });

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
    measure: UsageMeasure = `cost`,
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
            bucket,
            label: bucket === `month` ? monthLabel(start) : dayLabel(start),
            totals: totalsOf(bucketRows),
            rows: bucketRows,
            segments: providers.map((key) => ({
                key,
                value: measureOf(totalsOf(bucketRows.filter((row) => groupOf(row.provider) === key)), measure),
            })),
        }));
};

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

// Rounds up to a clean top whose half is clean too (1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8 x10^n), fine enough that the
// tallest column fills most of the plot: a $10.40 day under a $20 top left half the chart empty. Zero data still yields
// a positive top to draw against.
const NICE_STEPS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] as const;
export const niceMax = (max: number): number => {
    if (max <= 0) {
        return 1;
    }
    const magnitude = 10 ** Math.floor(Math.log10(max));
    const normalized = max / magnitude;
    // A hair of float slack, so 1.2 x 10 reads as 1.2 and not as just past it.
    const step = NICE_STEPS.find((candidate) => normalized <= candidate + 1e-9) ?? 10;
    return Math.round(step * magnitude * 1e6) / 1e6;
};

// The axis's own figures, its top and that top's half: round by choice, so they carry cents only where the half has some.
export const formatTick = (value: number, top: number, measure: UsageMeasure): string =>
    measure === `cost` ? formatMoney(value, { compact: true, whole: Number.isInteger(top / 2) }) : formatCompact(value);

// formatting

// A change against the previous window, arrowed rather than signed: "↑ 18%", "↓ 4.3%", "0%" level. The arrow carries the
// direction a colour also tints, so neither has to be read alone; the percentage is the kit's.
export const formatDelta = (value: number | undefined): string | undefined =>
    value === undefined ? undefined : value === 0 ? formatPercent(0, 0) : `${value > 0 ? `↑ ` : `↓ `}${formatPercent(Math.abs(value))}`;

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
