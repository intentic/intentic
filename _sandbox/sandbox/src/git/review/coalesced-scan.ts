import type { GitChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { Services } from "../../composition.js";
import { runtimeGeneration } from "../../seams/runtime-feed.js";

// How long a main-tree scan result is reused: absorbs a refetch burst, short enough a save still shows live.
const COALESCE_MS = 500;
// Warm a recently read Changes list after a land. Unattended sandboxes need no speculative git scans.
const WARM_AFTER_LAND_MS = 60_000;

export interface CoalescedScan {
    /** A person's read of the review set: joins a scan in flight or one just ended, or starts one. */
    readonly read: () => Promise<GitChanges>;
    /** Drops the memoized scan, so the next read is answered by a fresh one. */
    readonly invalidate: () => void;
}

/**
 * The review set's memoized scan. Refetches arrive in bursts across browsers: callers mid-scan share the in-flight
 * promise, and on the main tree the result is reused for COALESCE_MS after (`reusableUntil` at 0 marks a scan still in
 * flight); a checkout view only shares the flight. A main-tree scan started before the latest `landings` change (a
 * land's tracked derived writers starting or ending, a landed subject written) is never reused: the refetch that change
 * sets off must list what the writers wrote, not what was there before.
 *
 * A land into the main tree is scanned for twice, ahead of the editor asking. Once as its writes are in the tree
 * (`tree.written`), while the land still keeps its books: the statuses and code counts that scan takes are kept by what
 * they were read from, so the one the owner sees finds them made. Again as it is announced (`agent.landed`), its books
 * kept, which is when its files carry its name; the editor's request joins that one.
 */
export const createCoalescedScan = (
    services: Pick<Services, "perf" | "events">,
    mainTree: boolean,
    scanAll: () => Promise<GitChanges>,
    scannedRepos: () => number,
): CoalescedScan => {
    let scan: Promise<GitChanges> | undefined;
    let reusableUntil = 0;
    let landingGeneration = 0;
    // Callers sharing this in-flight scan, timed by hand (not `perf.track`, which evaluates fields up front and would
    // freeze this at 1); the ratio distinguishes a shared slow scan from a lone one.
    let shared = 0;
    let lastRead = -Infinity;

    const invalidate = (): void => {
        scan = undefined;
        reusableUntil = 0;
    };

    const scanShared = (): Promise<GitChanges> => {
        const generation = mainTree ? runtimeGeneration("landings") : 0;
        if (scan !== undefined && generation === landingGeneration && (reusableUntil === 0 || Date.now() < reusableUntil)) {
            shared += 1;
            return scan;
        }
        landingGeneration = generation;
        reusableUntil = 0;
        shared = 1;
        const from = process.hrtime.bigint();
        const elapsed = (): number => Number(process.hrtime.bigint() - from) / 1e6;
        // A scan a later one replaced while it ran leaves the memo to that one.
        const run = async (): Promise<GitChanges> => {
            try {
                const result = await scanAll();
                services.perf.record("git.scan", elapsed(), { repos: scannedRepos(), changed: result.repos.length, coalesced: shared });
                if (scan === started) {
                    reusableUntil = Date.now() + (mainTree ? COALESCE_MS : 0);
                }
                return result;
            } catch (error) {
                services.perf.record("git.scan", elapsed(), { repos: scannedRepos(), coalesced: shared }, true);
                // A failed scan is dropped, not cached, so the next caller retries fresh.
                if (scan === started) {
                    scan = undefined;
                }
                throw error;
            }
        };
        const started = run();
        scan = started;
        return started;
    };

    // A failed warm scan is dropped like any other; the read that follows retries and reports it.
    const warm = (): Promise<GitChanges> | undefined => {
        invalidate();
        return performance.now() - lastRead < WARM_AFTER_LAND_MS ? scanShared() : undefined;
    };
    if (mainTree) {
        services.events.subscribe("tree.written", warm);
        services.events.subscribe("workspace", (event) => (event.event === "agent.landed" && event.outcome === "landed" ? warm() : undefined));
    }

    return {
        read: () => {
            lastRead = performance.now();
            return scanShared();
        },
        invalidate,
    };
};
