import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { mapWindows, SPENT_UTILIZATION } from "@intentic/sandbox-contract/models/plan-pools";
import { opt } from "../../opt.js";
import type { ReadingsLog } from "./readings-log.js";

/* WHEN EACH WINDOW WOULD RUN DRY AT THE PACE IT IS BEING SPENT (UsageWindow.runsOutAt), worked out as each reading lands.

   Until 2026-12-24 the editor divided what a window had used by the time since it opened. That holds only while the
   window filled from its first minute. Claude's holiday reset emptied accounts mid-week and left their reset day where
   it was, so an account that went from 0 to 40% in 20 hours read as 40% in four and a half days, and nothing said it
   would be gone the next night. It also counted from the clock on the wall rather than from the reading, so between two
   readings the instant it named slid later by itself.

   So a pace is measured from reading to reading. What comes next starts at the last hour's pace, since a burst rarely
   lasts, and settles into the usual one: the faster of the pace since the window last began to fill and the last day's.
   Chosen by replaying this sandbox's readings and five months of its spend ledger: of the windows emptied before their
   reset that then ran out, the old way missed 68% of the weeks and 72% of the five-hour ones, this one 28% and 44%, and
   it does no worse on ordinary ones. Any of them is still off by hours on a week, so a surface says the instant roughly
   (formatRunOut). */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// How long the recent pace takes to settle into the usual one.
const SETTLING_MS = 2 * HOUR_MS;
// The share of a window's length its account must have been watched for before a pace is one: a first heavy turn would
// otherwise project the whole week gone.
const WATCHED_SHARE = 0.05;
// Use only climbs within a window, so a fall this far, in points, is the window emptied; a smaller one is rounding.
const EMPTIED_BY = 5;

// Points spent and the milliseconds they were spent over, both fading, so their ratio is a pace weighted to the latest.
interface Faded {
    readonly points: number;
    readonly overMs: number;
}

/** One window as one reading has it, taken at `at` (epoch ms), its reset in epoch seconds as the contract has it. */
export interface WindowPoint {
    readonly at: number;
    readonly utilization: number;
    readonly resetsAt?: number | undefined;
}

/** What the readings so far say of how one window is spent. */
export interface WindowSpend extends WindowPoint {
    // When it was first read, epoch ms.
    readonly since: number;
    // The reading it last began to fill from: its first, or the last one before it reopened or was emptied, then at 0.
    readonly filling: { readonly from: number; readonly utilization: number };
    readonly hour: Faded;
    readonly day: Faded;
}

const NOTHING: Faded = { points: 0, overMs: 0 };

// `points` spent evenly over the `lastedMs` just past, added to what is remembered.
const spentOver = (before: Faded, points: number, lastedMs: number, memoryMs: number): Faded => {
    const kept = Math.exp(-lastedMs / memoryMs);
    const overMs = memoryMs * (1 - kept);
    return { points: before.points * kept + (points / lastedMs) * overMs, overMs: before.overMs * kept + overMs };
};

// Whether the window reopened or was emptied between two readings. All of the later figure was then spent since; what was
// spent before that and after the earlier reading is on no reading, and is left out.
const beganAgain = (before: WindowPoint, after: WindowPoint): boolean =>
    (before.resetsAt !== undefined && after.at >= before.resetsAt * 1000) || before.utilization - after.utilization >= EMPTIED_BY;

/** Moves what is known of a window's spending on by one reading; a reading no later than the last changes nothing. */
export const stepSpend = (before: WindowSpend | undefined, point: WindowPoint): WindowSpend => {
    if (before === undefined) {
        return { ...point, since: point.at, filling: { from: point.at, utilization: point.utilization }, hour: NOTHING, day: NOTHING };
    }
    const lastedMs = point.at - before.at;
    if (lastedMs <= 0) {
        return before;
    }
    const again = beganAgain(before, point);
    const points = again ? point.utilization : Math.max(0, point.utilization - before.utilization);
    return {
        ...point,
        since: before.since,
        filling: again ? { from: before.at, utilization: 0 } : before.filling,
        hour: spentOver(before.hour, points, lastedMs, HOUR_MS),
        day: spentOver(before.day, points, lastedMs, DAY_MS),
    };
};

// Points a millisecond since the window last began to fill; 0 while that is too short a stretch to tell.
const fillingPace = ({ at, utilization, filling }: WindowSpend, openedAt: number, watchedMs: number): number => {
    const lastedMs = at - Math.max(openedAt, filling.from);
    return lastedMs < watchedMs ? 0 : (utilization - filling.utilization) / lastedMs;
};

/** When the window runs dry at its pace, in epoch seconds; undefined where it lasts to its reset or no pace is known. */
export const runsOutAt = (spend: WindowSpend, periodSeconds: number | undefined): number | undefined => {
    const left = SPENT_UTILIZATION - spend.utilization;
    if (periodSeconds === undefined || spend.resetsAt === undefined || left <= 0) {
        return undefined;
    }
    const periodMs = periodSeconds * 1000;
    const resetMs = spend.resetsAt * 1000;
    const watchedMs = WATCHED_SHARE * periodMs;
    if (spend.at >= resetMs || spend.at - spend.since < watchedMs) {
        return undefined;
    }
    const lately = spend.hour.points / spend.hour.overMs;
    const usually = Math.max(spend.day.points / spend.day.overMs, fillingPace(spend, resetMs - periodMs, watchedMs));
    const spentAhead = (aheadMs: number): number => usually * aheadMs + (lately - usually) * SETTLING_MS * (1 - Math.exp(-aheadMs / SETTLING_MS));
    // Spending ahead only grows, so it reaches what is left once, or not before the reset.
    let early = 0;
    let late = resetMs - spend.at;
    if (spentAhead(late) < left) {
        return undefined;
    }
    while (late - early > 1000) {
        const middle = (early + late) / 2;
        if (spentAhead(middle) < left) {
            early = middle;
        } else {
            late = middle;
        }
    }
    return Math.floor((spend.at + late) / 1000);
};

export interface SpendPace {
    // Takes an account's new reading into its pace and the readings log; answers it with when each window would run out.
    readonly noted: (provider: string, account: string, usage: AccountUsage) => Promise<AccountUsage>;
}

/** The pace of every window read in this process, picked up at the first reading from what the log kept. */
export const createSpendPace = (log: ReadingsLog): SpendPace => {
    const spends = new Map<string, WindowSpend>();
    const step = (account: string, windowId: string, point: WindowPoint): WindowSpend => {
        const key = `${account}\u0000${windowId}`;
        const spend = stepSpend(spends.get(key), point);
        spends.set(key, spend);
        return spend;
    };
    let replayed: Promise<void> | undefined;
    const replay = (): Promise<void> =>
        (replayed ??= log.read().then(
            (lines) => {
                for (const { account, at, windows } of lines) {
                    for (const { kind, utilization, resetsAt } of windows) {
                        step(account, kind, { at, utilization, resetsAt });
                    }
                }
            },
            // allow(silent-catch): an unreadable log starts every pace afresh, as a new sandbox's does.
            () => undefined,
        ));
    return {
        noted: async (provider, account, usage) => {
            await replay();
            // allow(silent-catch): the log is the pace's memory across restarts; a failed append costs it one line, never the reading.
            await log.append(provider, account, usage).catch(() => false);
            return mapWindows(usage, (window) => {
                const spend = step(account, window.id, { at: usage.measuredAt, utilization: window.utilization, resetsAt: window.resetsAt });
                return { ...window, ...opt("runsOutAt", runsOutAt(spend, window.periodSeconds)) };
            });
        },
    };
};
