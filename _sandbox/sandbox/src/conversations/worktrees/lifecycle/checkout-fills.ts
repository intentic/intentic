import { keyedLock } from "@intentic/base/async";

/* A CHECKOUT'S FILES ARE WRITTEN WITH THE REPOSITORY'S LOCK LET GO (2026-12-29). `git worktree add` makes the checkout's
   record, which is what the lock is for, and then writes every file, which is nearly all of its time: the largest
   repository here has 22,600. Under the lock, conversations starting there took turns at it, and every land, sync and
   version commit of that repository waited them out. Of the runs slow enough to be logged, 1,006 adds took 3.6 s on
   average and 60 holds of that repository's lock 15.9 s.

   So the record is made under the lock, marked unfinished (workspace/layout/unfinished-checkout.ts), and the files are
   written after it. What would touch such a checkout meanwhile, its own conversation asking for it again or taking it
   away, waits here for its files first, the lock held or not: writing them takes no lock, so nobody waits on each other. */

// One repository's checkouts written at once. Each is four git processes (shared-checkout.ts CHECKOUT_WORKERS), and one at
// a time is what the lock used to allow.
const FILLS_AT_ONCE = 3;

/** Writes the files of a checkout whose record stands, or takes the checkout away again and throws. */
export type Fill = () => Promise<void>;

interface CheckoutFills {
    /** Writes the checkout at `target`, told of before this returns: called with the repository's lock still held, whoever takes it next finds it. */
    readonly start: (repo: string, target: string, fill: Fill) => Promise<void>;
    /** Resolves once this process writes no files of the checkout at `target`, however that ended. */
    readonly settled: (target: string) => Promise<void>;
    /** Whether the files of any checkout are being written. */
    readonly writing: () => boolean;
}

export const createCheckoutFills = (): CheckoutFills => {
    const writing = new Map<string, Promise<void>>();
    const lanes = keyedLock<string>();
    let started = 0;
    return {
        start: (repo, target, fill) => {
            started += 1;
            const filled = lanes(`${started % FILLS_AT_ONCE} ${repo}`, fill);
            // The caller gets the failure through `filled`; anyone waiting here asks only whether it is over.
            const over = filled.catch(() => undefined).then(() => {
                if (writing.get(target) === over) {
                    writing.delete(target);
                }
            });
            writing.set(target, over);
            return filled;
        },
        settled: async (target) => writing.get(target),
        writing: () => writing.size > 0,
    };
};
