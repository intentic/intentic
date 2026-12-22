import { settleIndex } from "@intentic/base/git";
import { checkoutGeneration } from "../../../git/feed/checkout-feed.js";

// The indexes of a turn's checkouts written back once by the daemon (@intentic/base/git settleIndex), so the many
// statuses the turn's commands ask stay cheap. Only where something moved in the checkout since it was last done: a turn
// touches one or two of a dozen repositories, and the settle was a status of every one of them at every turn's start
// (2026-12-22). By the count netd keeps of the checkout's changes (git/feed); a checkout nothing counts is settled as
// before. A settle skipped or kept too long costs a status some re-reading, never an answer.

// Checkouts remembered, longest unsettled first out.
const SETTLED_KEPT = 1_024;
const settledAt = new Map<string, number>();

/** Settles the index of the checkout at `dir` unless nothing moved there since it was last settled; says whether it ran. */
export const settleCheckout = async (dir: string, settle: (dir: string) => Promise<boolean> = settleIndex): Promise<boolean> => {
    const now = await checkoutGeneration(dir);
    if (now !== undefined && settledAt.get(dir) === now) {
        return false;
    }
    settledAt.delete(dir);
    if (!(await settle(dir))) {
        return false;
    }
    // Read after it: the settle's own write of the index counts as a change of the checkout.
    const after = await checkoutGeneration(dir);
    if (after !== undefined) {
        settledAt.set(dir, after);
    }
    for (const oldest of settledAt.keys()) {
        if (settledAt.size <= SETTLED_KEPT) {
            break;
        }
        settledAt.delete(oldest);
    }
    return true;
};
