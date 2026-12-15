import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import {
    daySpan,
    type DayWindow,
    measureOf,
    monthShortLabel,
    type ProviderGroup,
    shiftDay,
    totalsOf,
    type UsageMeasure,
    type UsageTotals,
} from "./usageChart";

// The Usage tab's readings beyond the sums: what a window's spend was made of (the breakdown), when it happened (the
// activity map and its facts) and what the tokens were. Pure functions over the rollup rows, like usageChart.ts beside it.

const dayToMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);
// Monday-first (0 = Monday … 6 = Sunday): the week a working reader plans in, the same in every language here.
export const weekdayOf = (day: string): number => (new Date(dayToMs(day)).getUTCDay() + 6) % 7;

// The window's first day: its own, or for All time the ledger's first row. Undefined when nothing ran before its end.
export const firstDayOf = (rows: readonly UsageRollupRow[], window: DayWindow): string | undefined => {
    const from = window.from ?? rows.map((row) => row.day).toSorted()[0];
    return from === undefined || from > window.to ? undefined : from;
};

// Days the window spans, its own length or All time's from the first row: what a daily average divides by.
export const spanDaysOf = (rows: readonly UsageRollupRow[], window: DayWindow): number => {
    const from = firstDayOf(rows, window);
    return from === undefined ? 0 : daySpan(from, window.to);
};

// Average month, for a daily rate stated per month ("≈ $178 a month at this rate").
const MONTH_DAYS = 30.44;
export const monthlyAt = (total: number, spanDays: number): number | undefined => (spanDays <= 0 ? undefined : (total / spanDays) * MONTH_DAYS);

// the breakdown

export type BreakdownDimension = "model" | "agent" | "job" | "account";

export interface BreakdownEntry {
    // Undefined for the rows with no value for this dimension (main tree, a person's chat, a plain key): real spend, kept.
    readonly key: string | undefined;
    readonly label: string;
    readonly value: number;
    // Of the window's whole measure, 0 to 100, so the column of shares sums to 100 however many entries are shown.
    readonly share: number;
    readonly totals: UsageTotals;
    // Distinct provider series behind it; exactly one colours its bar, more than one falls back to achromatic.
    readonly providers: readonly string[];
}

// The measure by one dimension, biggest first, every entry (the screen decides how many to show and says the rest).
export const breakdownOf = (
    rows: readonly UsageRollupRow[],
    keyOf: (row: UsageRollupRow) => string | undefined,
    labelOf: (key: string) => string,
    unattributedLabel: string,
    groupOf: ProviderGroup,
    measure: UsageMeasure,
): BreakdownEntry[] => {
    const groups = new Map<string | undefined, UsageRollupRow[]>();
    for (const row of rows) {
        const key = keyOf(row);
        groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const whole = measureOf(totalsOf(rows), measure);
    return [...groups.entries()]
        .map(([key, members]): BreakdownEntry => {
            const totals = totalsOf(members);
            const value = measureOf(totals, measure);
            return {
                key,
                label: key === undefined ? unattributedLabel : labelOf(key),
                value,
                share: whole === 0 ? 0 : (100 * value) / whole,
                totals,
                providers: [...new Set(members.map((row) => groupOf(row.provider)))],
            };
        })
        .filter((entry) => entry.value > 0)
        .toSorted((left, right) => right.value - left.value);
};

// What one turn of it costs, or carries: the efficiency column a model's total alone can't show. Undefined with no turns.
export const perTurn = (totals: UsageTotals, measure: UsageMeasure): number | undefined =>
    totals.turns === 0 ? undefined : measureOf(totals, measure) / totals.turns;

// the activity map

// 0 is idle; 1 to 4 climb with the day's share of the busiest day, cut where a long tail of light days still reads as
// light and one heavy day doesn't flatten the rest.
export type ActivityLevel = 0 | 1 | 2 | 3 | 4;
const LEVEL_CUTS = [0.15, 0.35, 0.6] as const;
export const activityLevel = (value: number, max: number): ActivityLevel => {
    if (value <= 0 || max <= 0) {
        return 0;
    }
    const ratio = value / max;
    return ratio <= LEVEL_CUTS[0] ? 1 : ratio <= LEVEL_CUTS[1] ? 2 : ratio <= LEVEL_CUTS[2] ? 3 : 4;
};

export interface ActivityCell {
    readonly day: string;
    readonly value: number;
    readonly turns: number;
    readonly level: ActivityLevel;
    // Outside the window (the padding that squares its first and last week): drawn as nothing at all.
    readonly outside: boolean;
}

export interface ActivityGrid {
    // One column per week, Monday first, seven cells each.
    readonly weeks: readonly (readonly ActivityCell[])[];
    // A month's short name over the week its first day falls in, the first column's always.
    readonly months: readonly { readonly week: number; readonly label: string }[];
    // Whether All time was cut to its last year: a year of columns is what the map holds legibly.
    readonly clipped: boolean;
}

const ACTIVITY_WEEKS = 53;

// Each day's totals, read by day: the map and the facts both ask one day at a time.
const totalsByDay = (rows: readonly UsageRollupRow[]): ((day: string) => UsageTotals) => {
    const byDay = new Map<string, UsageRollupRow[]>();
    for (const row of rows) {
        byDay.set(row.day, [...(byDay.get(row.day) ?? []), row]);
    }
    return (day) => totalsOf(byDay.get(day) ?? []);
};

// A month's short name over the week its first day falls in, and over the first column whatever day opens it.
const monthLabelsOf = (weeks: readonly (readonly ActivityCell[])[]): ActivityGrid[`months`] => {
    const months: { week: number; label: string }[] = [];
    weeks.forEach((week, index) => {
        for (const cell of week.filter((entry) => !entry.outside)) {
            if (cell.day.endsWith(`-01`) || months.length === 0) {
                months.push({ week: index, label: monthShortLabel(cell.day) });
            }
        }
    });
    // A label one column after another collides: keep the later, the month that actually starts there.
    return months.filter((month, index) => months[index + 1] === undefined || months[index + 1]!.week - month.week >= 2);
};

export const activityGrid = (rows: readonly UsageRollupRow[], window: DayWindow, measure: UsageMeasure, maxWeeks = ACTIVITY_WEEKS): ActivityGrid => {
    const first = firstDayOf(rows, window);
    if (first === undefined) {
        return { weeks: [], months: [], clipped: false };
    }
    const gridEnd = shiftDay(window.to, 6 - weekdayOf(window.to));
    // The Monday `maxWeeks` columns back from the last one: All time past a year starts there, and says so.
    const earliest = shiftDay(gridEnd, -(maxWeeks * 7 - 1));
    const clipped = first < earliest;
    const from = clipped ? earliest : first;
    const totalsOn = totalsByDay(rows);
    let max = 0;
    for (let day = from; day <= window.to; day = shiftDay(day, 1)) {
        max = Math.max(max, measureOf(totalsOn(day), measure));
    }
    const cellOn = (day: string): ActivityCell => {
        if (day < from || day > window.to) {
            return { day, value: 0, turns: 0, level: 0, outside: true };
        }
        const totals = totalsOn(day);
        const value = measureOf(totals, measure);
        return { day, value, turns: totals.turns, level: activityLevel(value, max), outside: false };
    };
    const weeks: ActivityCell[][] = [];
    for (let monday = shiftDay(from, -weekdayOf(from)); monday <= gridEnd; monday = shiftDay(monday, 7)) {
        weeks.push(Array.from({ length: 7 }, (_, offset) => cellOn(shiftDay(monday, offset))));
    }
    return { weeks, months: monthLabelsOf(weeks), clipped };
};

export interface ActivityFacts {
    readonly activeDays: number;
    readonly spanDays: number;
    // Consecutive days with a turn, ending today, or yesterday while today is still young enough to have none yet.
    readonly currentStreak: number;
    readonly longestStreak: number;
    readonly busiest: { readonly day: string; readonly value: number } | undefined;
    // The weekday with the highest average, idle days counted; only once the window holds two of every weekday.
    readonly busiestWeekday: number | undefined;
}

export const activityFacts = (rows: readonly UsageRollupRow[], window: DayWindow, measure: UsageMeasure): ActivityFacts => {
    const from = firstDayOf(rows, window);
    if (from === undefined) {
        return { activeDays: 0, spanDays: 0, currentStreak: 0, longestStreak: 0, busiest: undefined, busiestWeekday: undefined };
    }
    const totalsOn = totalsByDay(rows);
    const days: { day: string; value: number; active: boolean }[] = [];
    for (let day = from; day <= window.to; day = shiftDay(day, 1)) {
        const totals = totalsOn(day);
        days.push({ day, value: measureOf(totals, measure), active: totals.turns > 0 });
    }
    let longest = 0;
    let run = 0;
    for (const entry of days) {
        run = entry.active ? run + 1 : 0;
        longest = Math.max(longest, run);
    }
    const back = days.toReversed();
    const startAt = back[0]?.active === true ? 0 : 1;
    const breakAt = back.slice(startAt).findIndex((entry) => !entry.active);
    const current = breakAt === -1 ? back.length - startAt : breakAt;
    const busiest = days.reduce<{ day: string; value: number } | undefined>(
        (best, entry) => (entry.value > 0 && (best === undefined || entry.value > best.value) ? { day: entry.day, value: entry.value } : best),
        undefined,
    );
    let busiestWeekday: number | undefined;
    if (days.length >= 14) {
        const sums = Array.from({ length: 7 }, () => ({ sum: 0, count: 0 }));
        for (const entry of days) {
            const slot = sums[weekdayOf(entry.day)]!;
            slot.sum += entry.value;
            slot.count += 1;
        }
        const averages = sums.map((slot) => (slot.count === 0 ? 0 : slot.sum / slot.count));
        const top = Math.max(...averages);
        busiestWeekday = top > 0 ? averages.indexOf(top) : undefined;
    }
    return {
        activeDays: days.filter((entry) => entry.active).length,
        spanDays: days.length,
        currentStreak: Math.max(0, current),
        longestStreak: longest,
        busiest,
        busiestWeekday,
    };
};

// the tokens

export type TokenKind = "input" | "cacheWrite" | "cacheRead" | "output";

export interface TokenPart {
    readonly kind: TokenKind;
    readonly tokens: number;
    readonly share: number;
}

// Every token the requests carried, by what it was: read fresh, written to the cache, served from it, or written back.
// In the order a turn spends them, so the bar reads left to right as a request does.
export const tokenParts = (totals: UsageTotals): TokenPart[] => {
    const parts: [TokenKind, number][] = [
        [`input`, totals.inputTokens],
        [`cacheWrite`, totals.cacheCreationTokens],
        [`cacheRead`, totals.cacheReadTokens],
        [`output`, totals.outputTokens],
    ];
    const whole = parts.reduce((sum, [, tokens]) => sum + tokens, 0);
    return parts.map(([kind, tokens]) => ({ kind, tokens, share: whole === 0 ? 0 : (100 * tokens) / whole }));
};
