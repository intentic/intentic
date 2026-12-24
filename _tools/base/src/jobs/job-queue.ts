import { errorMessage } from "../errors.js";

/* INSTALLS AND REMOVALS UNDER WAY, ONE AT A TIME: package managers take one lock (dpkg's, winget's installer), so a job
   waits behind the one before it. Each job is the caller's own record of it (its phase, its log); this keeps the order,
   the ones to list, and what a cancel does.

   A cancel ends what can be ended cleanly: a job still queued at once, a download by the signal its command runs under.
   Once a package manager puts files in place, stopping it would leave the package half set up, so the job holds, and a
   cancel waits for that to finish and then undoes it. A job that holds and has nothing to undo it with, a removal,
   finishes: the cancel is refused. */

export interface JobSteps {
    // Aborted by a cancel, but never while anything holds.
    readonly signal: AbortSignal;
    // Starts a stretch a cancel waits out; what it answers ends the stretch, once.
    readonly hold: () => () => void;
}

export type JobEnding =
    // `undoFailed`: what a cancelled job had done could not be undone.
    { readonly how: "done" } | { readonly how: "cancelled"; readonly undoFailed?: string } | { readonly how: "failed"; readonly error: unknown };

export interface QueuedJob<Job> {
    readonly id: string;
    readonly job: Job;
    readonly run: (steps: JobSteps) => Promise<void>;
    // Run after a cancel, whatever the work had reached; no cancel stops it.
    readonly undo?: ((steps: JobSteps) => Promise<void>) | undefined;
    // Told once, before the next job starts.
    readonly ended: (ending: JobEnding) => Promise<void> | void;
}

// What a cancel did: the job never starts, its command was stopped, it stops once what holds is done, it finishes
// because nothing could undo it, or there is no such job under way.
export type CancelAnswer = "dropped" | "stopping" | "waiting" | "refused" | "over";

export interface JobQueue<Job> {
    readonly add: (queued: QueuedJob<Job>) => void;
    // Every job still kept, oldest first; ended ones past their time are dropped here.
    readonly list: () => readonly Job[];
    readonly get: (id: string) => Job | undefined;
    readonly cancel: (id: string) => CancelAnswer;
    // Settles once every job there is has ended, any added meanwhile included.
    readonly idle: () => Promise<void>;
}

export interface JobQueueOptions<Job> {
    // How long an ended job stays listed.
    readonly keepMs: (job: Job) => number;
    readonly now?: (() => number) | undefined;
}

interface Entry<Job> {
    readonly queued: QueuedJob<Job>;
    readonly abort: AbortController;
    started: boolean;
    cancelled: boolean;
    held: number;
    endedAt: number | undefined;
}

const holdOn = <Job>(entry: Entry<Job>): (() => void) => {
    let over = false;
    entry.held += 1;
    return () => {
        if (over) {
            return;
        }
        over = true;
        entry.held -= 1;
        if (entry.cancelled && entry.held === 0) {
            entry.abort.abort();
        }
    };
};

// The undo's own steps: its signal never fires.
const undone = async <Job>({ queued }: Entry<Job>): Promise<JobEnding> => {
    try {
        await queued.undo?.({ signal: new AbortController().signal, hold: () => () => undefined });
        return { how: "cancelled" };
    } catch (error) {
        return { how: "cancelled", undoFailed: errorMessage(error) };
    }
};

const outcomeOf = async <Job>(entry: Entry<Job>): Promise<JobEnding> => {
    try {
        await entry.queued.run({ signal: entry.abort.signal, hold: () => holdOn(entry) });
    } catch (error) {
        if (!entry.cancelled) {
            return { how: "failed", error };
        }
    }
    return entry.cancelled ? await undone(entry) : { how: "done" };
};

export const createJobQueue = <Job>({ keepMs, now = Date.now }: JobQueueOptions<Job>): JobQueue<Job> => {
    const entries = new Map<string, Entry<Job>>();
    let last: Promise<void> = Promise.resolve();

    const end = async (entry: Entry<Job>, ending: JobEnding): Promise<void> => {
        entry.endedAt = now();
        await entry.queued.ended(ending);
    };
    const prune = (): void => {
        for (const [id, { endedAt, queued }] of entries) {
            if (endedAt !== undefined && now() - endedAt > keepMs(queued.job)) {
                entries.delete(id);
            }
        }
    };
    return {
        add: (queued) => {
            prune();
            const entry: Entry<Job> = { queued, abort: new AbortController(), started: false, cancelled: false, held: 0, endedAt: undefined };
            entries.set(queued.id, entry);
            const turn = async (): Promise<void> => {
                if (!entry.cancelled) {
                    entry.started = true;
                    await end(entry, await outcomeOf(entry));
                }
            };
            // An `ended` that threw keeps no later job from its turn.
            last = last.then(turn, turn);
        },
        list: () => {
            prune();
            return [...entries.values()].map(({ queued }) => queued.job);
        },
        get: (id) => entries.get(id)?.queued.job,
        cancel: (id) => {
            const entry = entries.get(id);
            if (entry === undefined || entry.endedAt !== undefined || entry.cancelled) {
                return "over";
            }
            if (entry.held > 0 && entry.queued.undo === undefined) {
                return "refused";
            }
            entry.cancelled = true;
            if (!entry.started) {
                void end(entry, { how: "cancelled" });
                return "dropped";
            }
            if (entry.held > 0) {
                return "waiting";
            }
            entry.abort.abort();
            return "stopping";
        },
        idle: async () => {
            let seen: Promise<void> | undefined;
            while (seen !== last) {
                seen = last;
                await last;
            }
        },
    };
};
