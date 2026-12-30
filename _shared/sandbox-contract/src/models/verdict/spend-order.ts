/* WHICH OF TWO ALLOWANCES WITH ROOM IS SPENT FIRST, once for the verdicts' order (plan-pools.ts preferredAccount) and the
   fan-out planner's (budget.ts choose), so the two never disagree on the rule.

   What is left of a window at its reset is lost. A five-hour window resets several times a day, and only so much of the
   week fits through each one, so an account that has one is spent a little at a time or not at all. An account metered by
   the week alone can be spent at any speed, on any day of it: it keeps, and it is the one a busy day empties. So:
   - `closing`: so much is left that it would have to go at twice the plan's own even pace to be used before the reset.
     First: keeping it any longer loses it;
   - `paced`: a window that refills within the day has plenty left. Next, since that window is lost in hours;
   - neither: metered by longer windows alone. Kept for when the paced ones are short;
   - `short`: the window that refills within the day has not enough left. Last, since a turn started there is cut off, and
     moves to another account with its whole context written to a second cache.
   Between two that stand alike, the one whose allowance renews first.

   Until 2026-12-30 the longest window's reset alone decided, and the shorter one was left out because it refills wherever
   the turn goes. One Claude account had 27% of its week left and no five-hour window, the other 65% of its five hours and
   70% of a week that reset eleven hours later: every new agent went to the first, which had nothing to slow it down, while
   the second's five-hour windows reset unspent. The reset had been made the rule on 2026-11-17, when 40% of a week went
   unspent ten hours before its reset beside another with six days to go; that allowance is `closing`. */

const HOURS_PER_DAY = 24;

/** How many times the plan's even pace the rest of an allowance must need for it to be `closing`. */
export const CLOSING_PACE = 2;

/** Points of 100 left that count as plenty in a window that refills within the day, where nothing says what a turn costs. */
export const PLENTY_LEFT = 50;

/** How an allowance stands in the order (above); undefined for one metered by longer windows alone. */
export type Spend = "closing" | "paced" | "short";

/** One window of an allowance, as this order reads it. */
export interface SpendWindow {
    // Points of 100 still to spend.
    readonly leftPoints: number;
    readonly periodHours?: number | undefined;
    // Undefined where nothing says: an idle five-hour window opens on its first use.
    readonly resetsInHours?: number | undefined;
}

/** The windows that say when an allowance renews: the longest of known length, or all of them where none states one. */
export const longestWindows = <T>(windows: readonly T[], periodOf: (window: T) => number | undefined): readonly T[] => {
    const known = windows.flatMap((window) => periodOf(window) ?? []);
    const longest = Math.max(...known);
    return known.length === 0 ? windows : windows.filter((window) => periodOf(window) === longest);
};

const deciding = (windows: readonly SpendWindow[]): readonly SpendWindow[] => longestWindows(windows, (window) => window.periodHours);

/** Hours until the allowance renews: its longest window's reset, the first of several that long; undefined where none says. */
export const renewsInHours = (windows: readonly SpendWindow[]): number | undefined => {
    const resets = deciding(windows).flatMap((window) => window.resetsInHours ?? []);
    return resets.length === 0 ? undefined : Math.min(...resets);
};

/** Hours until the allowance is `closing`, zero or less once it is; undefined where its length or its reset is unknown. */
export const closesInHours = (windows: readonly SpendWindow[]): number | undefined => {
    const longest = deciding(windows);
    const renews = renewsInHours(windows);
    const period = longest[0]?.periodHours;
    if (renews === undefined || period === undefined) {
        return undefined;
    }
    const left = Math.min(...longest.map((window) => window.leftPoints)) / 100;
    return renews - (left * period) / CLOSING_PACE;
};

/**
 * How an allowance stands in the order. `plenty` says of a window that refills within the day whether it has enough left:
 * the planner knows what runs on it, a verdict only what is left (PLENTY_LEFT).
 */
export const spendOf = <T extends SpendWindow>(windows: readonly T[], plenty: (window: T) => boolean): Spend | undefined => {
    const daily = windows.filter((window) => window.periodHours !== undefined && window.periodHours <= HOURS_PER_DAY);
    if (!daily.every(plenty)) {
        return "short";
    }
    if ((closesInHours(windows) ?? 1) <= 0) {
        return "closing";
    }
    return daily.length > 0 ? "paced" : undefined;
};

/** What the order reads of an account. `renews`: when its allowance renews, in any one unit; undefined where unknown. */
export interface Spendable {
    readonly spend?: Spend | undefined;
    readonly renews?: number | undefined;
}

const RANKED: readonly (Spend | undefined)[] = ["closing", "paced", undefined, "short"];

/** Below zero where `one` is spent before `other`, above where after it, zero where only their room tells them apart. */
export const spendOrder = (one: Spendable, other: Spendable): number => {
    const standing = RANKED.indexOf(one.spend) - RANKED.indexOf(other.spend);
    if (standing !== 0) {
        return standing;
    }
    const renews = one.renews ?? Number.POSITIVE_INFINITY;
    const otherRenews = other.renews ?? Number.POSITIVE_INFINITY;
    return renews === otherRenews ? 0 : renews < otherRenews ? -1 : 1;
};
