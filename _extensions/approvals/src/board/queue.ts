import { type ApprovalFix, type ApprovalSummary, beingFixed, waitsBehind } from "@intentic/sandbox-contract/schemas/approvals";

// WHERE AN ITEM STANDS ON THE AGENTS BOARD: in Attention while it waits on the reader, in Up next once they said yes to it, and
// at Finished's foot when it is done. Pure, so the rules are tested without a host.

// Going out within this is counted down and can still be stopped; past it, an item is scheduled and has a date to change.
const GOING_OUT_WINDOW = 2 * 60_000;

const MOVING_RANK = { running: 0, soon: 1, behind: 2, scheduled: 3 } as const;
/** How an approved or running item stands, which decides what its card says and which presses it has. */
export type Movement = keyof typeof MOVING_RANK;

export const movementOf = (item: ApprovalSummary, items: readonly ApprovalSummary[], at: number): Movement => {
    if (item.status === `running`) {
        return `running`;
    }
    if (!(item.status === `approved` && (item.scheduledAt ?? 0) - at <= GOING_OUT_WINDOW)) {
        return `scheduled`;
    }
    // Its date says nothing while another holds its login: it goes once that one is done or cleared.
    return waitsBehind(item, items) === undefined ? `soon` : `behind`;
};

/** What was said yes to in this window just now, each with when its card has stood long enough (writes/justApproved.ts). */
export type JustApproved = ReadonlyMap<string, number>;

/** In the hold its yes started: its card stays where that was pressed, counting down, with the way to call it back. */
export const isHeld = (item: ApprovalSummary, items: readonly ApprovalSummary[], at: number, just: JustApproved): boolean =>
    at < (just.get(item.id) ?? 0) && movementOf(item, items, at) === `soon`;

// Soonest first, undated last: undated still goes ahead at once, but it's owed a decision about when.
const due = (item: ApprovalSummary): number => item.scheduledAt ?? Number.MAX_SAFE_INTEGER;

/**
 * What the reader said yes to and is still to happen: running, then counting down, then waiting its turn, then by date; and
 * last what failed and has an agent on the cause. One an agent is carrying out is left to that agent's own card.
 */
export const aheadOf = (items: readonly ApprovalSummary[], at: number, just: JustApproved, fixes?: Readonly<Record<string, ApprovalFix>>): readonly ApprovalSummary[] => {
    const rank = (item: ApprovalSummary): number => MOVING_RANK[movementOf(item, items, at)];
    return [
        ...items
            .filter((item) => (item.status === `approved` && !isHeld(item, items, at, just)) || (item.status === `running` && item.conversationId === undefined))
            .toSorted((left, right) => rank(left) - rank(right) || due(left) - due(right)),
        ...items.filter((item) => beingFixed(item, fixes)),
    ];
};
