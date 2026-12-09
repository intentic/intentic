import { opt } from "../../../../opt.js";

/* WHAT THIS DAEMON HAS PROMISED ITS DISK TO, one ledger for every job that writes it (2026-12-08). A job is admitted by
   the room a reading shows (disk-room.ts), but the reading cannot show what a job admitted a moment ago has not written
   yet: two first checkouts, or two new offload trees, starting together would each spend the same free space. So each
   admitted job promises what it is expected to grow, and every admission counts what is promised beside the reading.
   Before this a first checkout reserved per volume (checkout-admission.ts) and the offload pool kept its own count of the
   trees being made (offload-trees.ts), two books that never saw each other's promises on one runner's one disk.

   A promise stands until its growth shows in a reading. Released, it still counts against any reading taken before the
   release: the host writes its reserve once a minute (schemas/host-reserve.ts), so a tree measured and released at 12:00:30
   is in a reading of 12:01 but not in the one of 12:00. A statfs reading is taken now, so a release counts at once there.

   And a job under way can hold its promises past the step that made them (`hold`): a delegated conversation's checkout
   is written in seconds, but its builds land in it through the turn, so on a runner the checkout's promise stands until
   the turn ends and what the checkout grew to is measured (runners/runner-service.ts). Bytes already written are counted
   twice meanwhile, in the reading and in the promise; that errs on the side of the reserve. */

// A release older than this is in any reading still fresh enough to admit by (HOST_RESERVE_STALE_MS's figure).
const FORGET_RELEASED_MS = 10 * 60_000;

interface Entry {
    readonly bytes: number;
    readonly what: string;
    readonly job: string | undefined;
    // When it was let go; absent while it stands.
    releasedAt?: number;
    // Released while its job was held: it goes when the hold ends.
    waiting?: boolean;
}

// One promise as the ledger shows it, for a log line or a test.
export interface DiskPromise {
    readonly bytes: number;
    readonly what: string;
    readonly job?: string;
}

export interface DiskLedger {
    /** Promises `bytes` to `what` (`job`: the conversation or run it belongs to); the answer lets it go, once. */
    readonly promise: (bytes: number, what: string, job?: string) => () => void;
    /** What is promised and not yet in a reading taken at `asOf`: every promise standing, and those let go after it. */
    readonly promised: (asOf: number) => number;
    /** Holds `job` open: a promise of it let go meanwhile waits for the answer, which ends the hold. Holds nest. */
    readonly hold: (job: string) => () => void;
    /** The promises standing now. */
    readonly standing: () => DiskPromise[];
}

export const createDiskLedger = (now: () => number = Date.now): DiskLedger => {
    const entries = new Set<Entry>();
    const holds = new Map<string, number>();
    const forget = (at: number): void => {
        for (const entry of entries) {
            if (entry.releasedAt !== undefined && at - entry.releasedAt > FORGET_RELEASED_MS) {
                entries.delete(entry);
            }
        }
    };
    return {
        promise: (bytes, what, job) => {
            const entry: Entry = { bytes: Math.max(0, Math.round(bytes)), what, job };
            entries.add(entry);
            return () => {
                if (entry.releasedAt !== undefined || entry.waiting === true) {
                    return;
                }
                if (job !== undefined && (holds.get(job) ?? 0) > 0) {
                    entry.waiting = true;
                    return;
                }
                entry.releasedAt = now();
            };
        },
        promised: (asOf) => {
            forget(now());
            let total = 0;
            for (const entry of entries) {
                if (entry.releasedAt === undefined || entry.releasedAt > asOf) {
                    total += entry.bytes;
                }
            }
            return total;
        },
        hold: (job) => {
            holds.set(job, (holds.get(job) ?? 0) + 1);
            let ended = false;
            return () => {
                if (ended) {
                    return;
                }
                ended = true;
                const left = (holds.get(job) ?? 1) - 1;
                if (left > 0) {
                    holds.set(job, left);
                    return;
                }
                holds.delete(job);
                const at = now();
                for (const entry of entries) {
                    if (entry.job === job && entry.waiting === true) {
                        entry.waiting = false;
                        entry.releasedAt = at;
                    }
                }
            };
        },
        standing: () =>
            [...entries]
                .filter((entry) => entry.releasedAt === undefined)
                .map(({ bytes, what, job }) => ({ bytes, what, ...opt("job", job) })),
    };
};

// This daemon's own: a checkout and an offload tree on one disk are promised in the same book.
export const diskLedger: DiskLedger = createDiskLedger();
