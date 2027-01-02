import type { BacklogPace, BacklogSummary, BacklogUntil } from "@intentic/sandbox-contract/schemas/backlogs";

// Where a list worked through in batches stands, for the card that says it. `standingOf` and `underWay` are the contract's
// own: the daemon derives the summary's `standing` from its ledger and the driving session's live facts (AgentNext), and no
// surface rebuilds "running" from batchNow, which stays non-empty while a held batch's turn waits for its allowance or retry.

export { onBoard, SOON_MS, standingOf, type BacklogStanding, underWay } from "@intentic/sandbox-contract/schemas/backlogs";

/** How many items are left to where the run ends: a month's end leaves out what came after it. */
export const leftOf = ({ pace, counts, months }: BacklogSummary): number => {
    const last = pace.kind === `going` && pace.until?.kind === `month` ? pace.until.month : undefined;
    // A month's `waiting` holds the batch being worked on too.
    return last === undefined ? counts.waiting : Math.max(0, months.reduce((sum, { month, waiting }) => sum + (month <= last ? waiting : 0), 0) - counts.working);
};

/** A moment inside a month ("2026-07") that is that month on every clock. */
export const monthAt = (month: string): number => Date.parse(`${month}-15T12:00:00Z`);

export type UntilKind = BacklogUntil[`kind`] | `stopped`;
export const untilKind = (until: BacklogUntil | undefined): UntilKind => until?.kind ?? `stopped`;

/** The pace a press on Off, Daily or Keep going sets, with the hour or the end it last had where it is that one already. */
const DAILY_AT = `08:00`;
export const paceOf = (kind: BacklogPace[`kind`], now: BacklogPace): BacklogPace => {
    if (kind === now.kind) {
        return now;
    }
    return kind === `daily` ? { kind, at: DAILY_AT } : { kind };
};
