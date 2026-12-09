import type { Logger } from "pino";
import { diskLedger, type DiskLedger } from "../../system/resources/storage/disk-room/disk-ledger.js";
import type { GrowthBook } from "../../system/resources/storage/disk-room/job-growth.js";
import { measureTree } from "../offload/offload-trees.js";

/* WHAT A DELEGATED CONVERSATION'S CHECKOUT GROWS TO ON THIS RUNNER (2026-12-08). Its first turn promises its checkout's
   expected size when the checkout is written (checkout-admission.ts), but what fills a runner's disk is mostly what its
   builds leave there afterwards: a Rust target/ of tens of gigabytes lands through the turn, long after the checkout
   stood. So a turn here holds its conversation's promises open in the disk ledger until it ends, then measures each repo's
   checkout and keeps that size in the runner's book of what its jobs grew (job-growth.ts `checkout`): the next checkout of
   that repo is promised what checkouts of it really grew to here, and the promise goes only once the growth it stood for
   is on the disk to be read. */

export interface TurnGrowthDeps {
    readonly growth: GrowthBook;
    // The repos the conversation's checkout holds here, read when its turn ends.
    readonly repos: (conversationId: string) => readonly string[];
    readonly worktreeDir: (conversationId: string, repo: string) => string;
    readonly logger: Pick<Logger, "warn">;
    readonly ledger?: DiskLedger;
    // du's total of a folder; measureTree by default.
    readonly measure?: (dir: string) => Promise<number | undefined>;
}

/**
 * What each repo's own checkout takes, nested ones left out of the one they sit in (the root's checkout holds the others'
 * folders). A repo whose folder could not be measured is left out. Pure over the sizes given.
 */
export const ownSizes = (dirs: readonly { readonly repo: string; readonly dir: string; readonly bytes: number | undefined }[]): Map<string, number> => {
    const sizes = new Map<string, number>();
    for (const { repo, dir, bytes } of dirs) {
        if (bytes === undefined) {
            continue;
        }
        // Only the folders directly inside it: one nested in a nested one is already in that one's total.
        const inside = dirs.filter((other) => other.dir.startsWith(`${dir}/`));
        const nested = inside.filter((other) => !inside.some((outer) => outer !== other && other.dir.startsWith(`${outer.dir}/`)));
        if (nested.some((other) => other.bytes === undefined)) {
            continue;
        }
        sizes.set(repo, Math.max(0, bytes - nested.reduce((total, other) => total + (other.bytes ?? 0), 0)));
    }
    return sizes;
};

/** Measures the conversation's checkouts here and keeps each repo's size in the book. */
const recordCheckoutGrowth = async (deps: TurnGrowthDeps, conversationId: string): Promise<void> => {
    const measure = deps.measure ?? measureTree;
    const dirs = await Promise.all(
        deps.repos(conversationId).map(async (repo) => {
            const dir = deps.worktreeDir(conversationId, repo);
            return { repo, dir, bytes: await measure(dir) };
        }),
    );
    for (const [repo, bytes] of ownSizes(dirs)) {
        await deps.growth.record("checkout", repo, bytes);
    }
};

/**
 * Holds the conversation's disk promises through its turn. The answer, called as the turn ends, measures its checkouts
 * and then lets the promises go; it never throws.
 */
export const holdTurnGrowth = (deps: TurnGrowthDeps, conversationId: string): (() => Promise<void>) => {
    const end = (deps.ledger ?? diskLedger).hold(conversationId);
    return async () => {
        try {
            await recordCheckoutGrowth(deps, conversationId);
        } catch (error) {
            deps.logger.warn({ err: error, conversationId }, "runner: what a turn's checkout grew to could not be measured");
        } finally {
            end();
        }
    };
};
