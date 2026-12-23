import { z } from "zod";
import { storedJson, storeJson, wakePaceKey } from "../../../../app/storage/browserStorage";

// HOW LONG THIS SANDBOX TAKES TO WAKE, learned from its own last few wakes in this browser: one asleep on the reader's
// own computer is back in a few seconds, a hosted one in about twenty, one built to order in minutes, and each keeps its
// own pace. The ring (waitReading.ts) fills against it, a time is only said when there is one worth saying, and "longer
// than usual" means longer than THIS sandbox's usual.

/** What a wake is expected to take, and from when it is late. */
export interface WakePace {
    readonly expectedMs: number;
    readonly lateMs: number;
}

export type WakeLane = `own` | `hosted` | `built`;

// Until a wake here has been seen: what a healthy one takes, and later than any healthy one would be. A computer whose
// `ic` cannot hold its ask open hears of a wake only every fifteen seconds, so its first is not called late before that.
export const UNLEARNED: Record<WakeLane, WakePace> = {
    own: { expectedMs: 8_000, lateMs: 25_000 },
    // From the warm pool; and a machine that pulls its image first.
    hosted: { expectedMs: 20_000, lateMs: 45_000 },
    built: { expectedMs: 2 * 60_000, lateMs: 4 * 60_000 },
};

// The median of this many: one slow wake neither stalls the ring nor makes the next one look late.
const KEPT = 5;
// A wake outside this taught nothing: one already on its way before the reader came, or one that went wrong.
const SHORTEST_MS = 500;
const LONGEST_MS = 5 * 60_000;

const Learned = z.array(z.number());

const median = (values: readonly number[]): number => {
    const sorted = values.toSorted((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** The pace `took` (the last wakes, in ms) gives, else the lane's own. Late is twice as long, and by no less than 8 s. */
export const paceOf = (took: readonly number[], lane: WakeLane): WakePace => {
    if (took.length === 0) {
        return UNLEARNED[lane];
    }
    const expectedMs = median(took);
    return { expectedMs, lateMs: Math.max(expectedMs * 2, expectedMs + 8_000) };
};

export const wakePace = (sandboxId: string, lane: WakeLane): WakePace => paceOf(storedJson(wakePaceKey(sandboxId), Learned) ?? [], lane);

/** A wake watched from the click to a sandbox that answers. */
export const learnWake = (sandboxId: string, ms: number): void => {
    if (ms < SHORTEST_MS || ms > LONGEST_MS) {
        return;
    }
    const key = wakePaceKey(sandboxId);
    storeJson(key, [...(storedJson(key, Learned) ?? []), Math.round(ms)].slice(-KEPT));
};
