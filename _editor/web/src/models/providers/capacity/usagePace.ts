import { SPENT_UTILIZATION } from "@intentic/sandbox-contract/models/plan-pools";
import { formatDayMonth, formatWeekday, formatWhen } from "@intentic/ui/format";
import { sandboxNow } from "../../agent-status/sandboxClock";
import { type PlanLimitPool, poolPeriod } from "../usage/usageStatus";
import { verdictNow } from "./verdictClock";

// PACE: where an even spend across the window would leave a pool by now, so a bar reads against the clock and not only
// against itself. "40% left" is plenty two days before a weekly reset and trouble six days before it; the bar alone
// can't say which. Drawn as a tick on the track at the share of the window still to run: a fill reaching past it is
// spending slower than the window allows, one falling short of it is spending ahead. Words come only when the pool would
// be empty before it resets, since that is the one case a reader must act on; the sandbox works out when, from every
// reading it has taken (UsageWindow.runsOutAt), and one older than that says nothing.
export interface PoolPace {
    // Percent of the allowance an even spend would have left now, on the meter's own scale (0 to 100, the fill's).
    readonly mark: number;
    // When the pool runs dry at the pace it is being spent (epoch seconds), when that comes before it resets.
    readonly runsOutAt: number | undefined;
}

// So early in a window the tick would sit on the bar's end.
const MARKED_FROM = 0.025;

/** A pool's pace against its window, as of `now` (the sandbox's clock); undefined when there is no clock to read it
 * against (no reset or no length published), when the reading is not live (lapsed, no longer reported), when the pool
 * is spent (its reset is all that matters then), or so early in the window that the tick would sit on the bar's end. */
export const poolPace = (
    pool: Pick<PlanLimitPool, `periodSeconds` | `percent` | `resetsAt` | `runsOutAt` | `lapsedAt` | `missingSince`>,
    now: number = sandboxNow(verdictNow()),
): PoolPace | undefined => {
    const period = poolPeriod(pool);
    if (
        pool.resetsAt === undefined ||
        period === undefined ||
        pool.lapsedAt !== undefined ||
        pool.missingSince !== undefined ||
        pool.percent >= SPENT_UTILIZATION
    ) {
        return undefined;
    }
    const share = 1 - (pool.resetsAt * 1000 - now) / (period.seconds * 1000);
    // A reset further off than one window means the length was misread; past the reset, the reading has lapsed.
    if (share < MARKED_FROM || share >= 1) {
        return undefined;
    }
    // An instant gone by with the pool still open was wrong, and its next reading names another.
    return { mark: 100 * (1 - share), runsOutAt: pool.runsOutAt !== undefined && pool.runsOutAt * 1000 > now ? pool.runsOutAt : undefined };
};

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

// When a pool would run out (UsageWindow.runsOutAt), no finer than the estimate is good for: it is off by a quarter to a
// half of the way there, so "Fri 05:59" said three days ahead is a precision nobody has. To ten minutes within three
// hours, to the hour within two days, the day alone past that. Rounded down, so it is never said to fall after the reset
// it comes before.
export const formatRunOut = (epochSeconds: number, now: number = Date.now()): string => {
    const at = epochSeconds * 1000;
    const ahead = at - now;
    if (ahead > 48 * HOUR_MS) {
        return ahead < 6 * 24 * HOUR_MS ? formatWeekday(at) : formatDayMonth(at);
    }
    const step = ahead < 3 * HOUR_MS ? 10 : 60;
    const minutes = new Date(at).getMinutes();
    const rounded = new Date(at).setMinutes(minutes - (minutes % step), 0, 0);
    return formatWhen(rounded < now ? at : rounded, now);
};
