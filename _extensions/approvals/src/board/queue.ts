import { type ApprovalFix, type ApprovalSummary, beingFixed, waitsBehind } from "@intentic/sandbox-contract/schemas/approvals";
import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import { formatClock, formatDate, formatDayMonth, formatWeekdayTime } from "@intentic/extension-ui/format";

// THE BOARD ANSWERS THREE QUESTIONS, IN THIS ORDER: what waits on me, what is on its way, what was done. Until 2026-12-28
// it drew one heading per stored status, eight of them, two of which ("Needs you", "Needs your review") said the same thing.
// Pure, so the rules are tested without a host.

// Going out within this is counted down and can still be stopped; past it, an item is scheduled and has a date to change.
// Wider than the hold a yes starts, since an item two minutes out is just as urgent.
const GOING_OUT_WINDOW = 2 * 60_000;

/** Counting down, or due already: the reader's last moment to stop it. */
export const goesOutSoon = (item: ApprovalSummary, at: number): boolean => item.status === `approved` && (item.scheduledAt ?? 0) - at <= GOING_OUT_WINDOW;

// Soonest first, undated last: undated still goes ahead at once, but it's owed a decision about when.
const due = (item: ApprovalSummary): number => item.scheduledAt ?? Number.MAX_SAFE_INTEGER;
const bySoonest = (left: ApprovalSummary, right: ApprovalSummary): number => due(left) - due(right);

/** What waits on the reader and what they said yes to, each in the order it is drawn. */
export interface Board {
    /** Tried and stopped, with nobody on why. A blocked item is drawn from `blockedGroups`, one card for all that one thing stopped. */
    readonly failed: readonly ApprovalSummary[];
    readonly proposed: readonly ApprovalSummary[];
    /** Tried and stopped, with an agent on the cause: it waits on that agent, and on the reader again once it is through. */
    readonly mending: readonly ApprovalSummary[];
    /** Running, then counting down, then waiting its turn, then by date. */
    readonly moving: readonly ApprovalSummary[];
    /** Newest first. */
    readonly done: readonly ApprovalSummary[];
}

const MOVING_RANK = { running: 0, soon: 1, behind: 2, scheduled: 3 } as const;
/** How an approved or running item stands, which decides what its row says and which presses it has. */
export type Movement = keyof typeof MOVING_RANK;

export const movementOf = (item: ApprovalSummary, items: readonly ApprovalSummary[], at: number): Movement => {
    if (item.status === `running`) {
        return `running`;
    }
    if (!goesOutSoon(item, at)) {
        return `scheduled`;
    }
    // Its date says nothing while another holds its login: it goes once that one is done or cleared.
    return waitsBehind(item, items) === undefined ? `soon` : `behind`;
};

/** `items` is the slice on show; `all` the whole queue, since what an item waits behind may be in another slice. */
export const boardOf = (items: readonly ApprovalSummary[], all: readonly ApprovalSummary[], at: number, fixes?: Readonly<Record<string, ApprovalFix>>): Board => {
    const rank = (item: ApprovalSummary): number => MOVING_RANK[movementOf(item, all, at)];
    return {
        failed: items.filter((item) => item.status === `failed` && !beingFixed(item, fixes)).toSorted(bySoonest),
        mending: items.filter((item) => beingFixed(item, fixes)).toSorted(bySoonest),
        proposed: items.filter((item) => item.status === `proposed`).toSorted(bySoonest),
        moving: items
            .filter((item) => item.status === `approved` || item.status === `running`)
            .toSorted((left, right) => rank(left) - rank(right) || bySoonest(left, right)),
        // A record with no `finishedAt` sorts last, not to the top on a 0.
        done: items.filter((item) => item.status === `done`).toSorted((left, right) => (right.finishedAt ?? 0) - (left.finishedAt ?? 0)),
    };
};

/** A held wake with a deadline runs by itself, so it is on its way rather than waiting on anyone. */
export const startsItself = (wake: AutomationApproval): boolean => wake.autoRunAt !== undefined;

const DAY = 24 * 3_600_000;
/**
 * When something was done, as short as it can be told apart by: the time today, the weekday and time this week, then the
 * day. A column of "Dec 26, 2026, 15:25" says the year on every line; the whole moment is on hover and in the open row.
 */
export const doneAt = (at: number, now: number): string => {
    const midnight = new Date(now).setHours(0, 0, 0, 0);
    if (at >= midnight) {
        return formatClock(at);
    }
    // Six days, not seven: a week back is the same weekday as today.
    if (midnight - at < 6 * DAY) {
        return formatWeekdayTime(at);
    }
    return new Date(at).getFullYear() === new Date(now).getFullYear() ? formatDayMonth(at) : formatDate(at);
};
