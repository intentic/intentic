import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { within } from "@intentic/base/async";
import type { CopyJob } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { z } from "zod";
import { itemWords } from "../item-words.js";
import { CopyRefusal } from "../wire/asks.js";
import { DiskFullError } from "./disk-room.js";
import type { StoredItem, StoredJob } from "./job-store.js";
import { type CopyLink, type Link, oneLine } from "./link.js";
import { isEnded, isOver, type LiveItem, type LiveJob, jobView, liveJob } from "./live-job.js";
import { type RunDeps, runItems, settleKind } from "./run-items.js";

/* EVERY COPY THIS SANDBOX MAKES, from the press that starts it until it is put away: started, stopped, tried again, undone,
 * and picked up where it was by the next process. What an item replaced is kept as long as the job is, so putting the job
 * away is what makes a copy final. */

// Ended copies put themselves away after this long, or when more than so many wait: what they kept is a second copy of
// everything they replaced.
const KEPT_MS = 30 * 24 * 60 * 60 * 1000;
const KEPT_JOBS = 10;

export interface JobsDeps extends RunDeps {
    readonly linkTo: (link: Link) => CopyLink;
    // Keeps the machine awake while a copy runs; answers the release.
    readonly hold: (label: string) => () => void;
    readonly workspaceRoot: string;
}

// Why a call on a job cannot be done, for its route to answer.
export class CopyJobError extends Error {
    constructor(
        message: string,
        readonly missing = false,
    ) {
        super(message);
        this.name = "CopyJobError";
    }
}

export interface StartItem {
    readonly item: Pick<StoredItem, "id" | "kind" | "label" | "mark" | "bytes" | "of" | "replaces" | "buildSteps">;
    // Equal here already: nothing to bring.
    readonly same: boolean;
}

export interface CopyJobs {
    // Newest first.
    readonly views: () => readonly CopyJob[];
    readonly start: (link: Link, items: readonly StartItem[], credentials: boolean) => Promise<CopyJob>;
    readonly retry: (id: string, items?: readonly string[]) => Promise<CopyJob>;
    readonly undo: (id: string, items?: readonly string[]) => Promise<CopyJob>;
    readonly cancel: (id: string) => Promise<CopyJob>;
    readonly dismiss: () => Promise<void>;
    // Picks up what the last process left, once at boot.
    readonly resume: () => Promise<void>;
    readonly stop: () => Promise<void>;
}

const BegunSchema = z.object({ begun: z.array(z.string()) });
const TELL_MS = 20_000;
const STOP_SHOWN_MS = 2000;

export const createCopyJobs = (deps: JobsDeps): CopyJobs => {
    const jobs = new Map<string, LiveJob>();
    const { store, now, logger } = deps;

    const found = (id: string): LiveJob => {
        const job = jobs.get(id);
        if (job === undefined) {
            throw new CopyJobError("There is no such copy.", true);
        }
        return job;
    };

    // Lets the source forget the copy; when it does not answer now, its grant ends by itself.
    const tellEnded = async (job: LiveJob): Promise<void> => {
        if (job.stored.told === true || job.stored.begun !== true) {
            return;
        }
        try {
            await oneLine(job.link, { ask: "end", job: job.id }, z.unknown(), AbortSignal.timeout(TELL_MS));
            job.stored.told = true;
            if (jobs.has(job.id)) {
                await job.save();
            }
        } catch (error) {
            logger.info({ job: job.id, why: itemWords(error, "here") }, "copies: the other sandbox was not told a copy ended");
        }
    };

    const finish = async (job: LiveJob): Promise<void> => {
        if (leaving(job)) {
            return;
        }
        job.stored.phase = job.cancelling ? "cancelled" : "done";
        if (job.cancelling) {
            delete job.stored.note;
        }
        job.stored.endedAt = now();
        job.stored.updatedAt = now();
        // One with items to try again still needs its source. Read before the write, during which they may be tried again.
        const over = job.cancelling || job.items.every(({ stored }) => stored.phase !== "failed");
        await job.save();
        logger.info(
            { job: job.id, phase: job.stored.phase, failed: job.items.filter(({ stored }) => stored.phase === "failed").length },
            "copies: a copy ended",
        );
        deps.changed();
        if (over) {
            // Not waited for: a source that is asleep would keep the job from being put away.
            void tellEnded(job);
        }
    };

    // Runs something of a job beside whatever else runs of it; the last to end ends the job.
    const under = (job: LiveJob, task: () => Promise<void>): void => {
        const release = deps.hold(`Copying from ${job.stored.from.name}`);
        job.running += 1;
        const work: { over?: Promise<void> } = {};
        work.over = (async () => {
            try {
                await task();
            } catch (error) {
                logger.warn({ err: error, job: job.id }, "copies: a part of a copy failed");
            }
            job.running -= 1;
            if (job.running === 0 && job.stored.endedAt === undefined) {
                await finish(job).catch((error: unknown) => logger.warn({ err: error, job: job.id }, "copies: ending a copy failed"));
            }
            if (work.over !== undefined) {
                job.work.delete(work.over);
            }
            release();
            deps.changed();
        })();
        job.work.add(work.over);
    };

    // Everything of a job that is running, whatever is started of it meanwhile.
    const quiet = async (job: LiveJob): Promise<void> => {
        while (job.work.size > 0) {
            await Promise.all(job.work);
        }
    };

    const leaving = (job: LiveJob): boolean => job.ending.signal.aborted && !job.cancelling;

    const launch = (job: LiveJob, numbers: readonly number[]): void => {
        job.stored.phase = "running";
        delete job.stored.note;
        delete job.stored.endedAt;
        job.stored.updatedAt = now();
        job.refused = undefined;
        under(job, async () => await runItems(deps, job, numbers));
    };

    const numbersOf = (job: LiveJob, ids: readonly string[] | undefined, fits: (item: LiveItem) => boolean): number[] => {
        const named = ids === undefined ? undefined : new Set(ids);
        return job.items.flatMap((item, n) => (fits(item) && named?.has(item.stored.id) !== false ? [n] : []));
    };

    const busyIn = (id: string): boolean =>
        [...jobs.values()].some((job) => job.items.some((item) => item.stored.id === id && (!isEnded(item) || item.stored.undoing === true)));

    const undoItem = async (job: LiveJob, n: number): Promise<void> => {
        const item = job.items[n];
        const kind = deps.inventory.kindOf(item?.stored.id ?? "");
        if (item === undefined || kind?.undo === undefined) {
            return;
        }
        if (leaving(job)) {
            // Still marked: the next process puts it back.
            return;
        }
        const { undo } = kind;
        try {
            await deps.placing(kind).run(async () => await undo(item.stored.id, await store.readNote(job.id, n, "undo")));
            Object.assign(item.stored, { phase: "undone", undoable: false, undoing: false });
            delete item.stored.next;
            delete item.stored.app;
            if (kind.settle !== undefined) {
                job.stored.unsettled = [...new Set([...(job.stored.unsettled ?? []), kind.kind])];
            }
        } catch (error) {
            logger.warn({ err: error, job: job.id, item: item.stored.id }, "copies: undoing an item failed");
            Object.assign(item.stored, {
                phase: "done",
                undoing: false,
                error: `It could not be put back: ${itemWords(error, "here")}`.slice(0, 500),
            });
        }
        item.detail = undefined;
        job.stored.updatedAt = now();
        await job.save();
        deps.changed();
        if (item.stored.phase === "undone") {
            for (const volume of ["workspace", "history"] as const) {
                await rm(store.folder(job.id, n, volume), { recursive: true, force: true });
            }
        }
    };

    // The last put in goes first: what rests on something is taken out before it.
    const undoing = (job: LiveJob, numbers: readonly number[]): void => {
        const order = numbers.toSorted((a, b) => (job.items[b]?.stored.order ?? 0) - (job.items[a]?.stored.order ?? 0));
        for (const n of order) {
            const item = job.items[n];
            if (item !== undefined) {
                delete item.stored.error;
                Object.assign(item.stored, { phase: "setting-up", undoing: true });
                item.detail = "Putting it back";
                item.progress = undefined;
            }
        }
        under(job, async () => {
            await job.save();
            for (const n of order) {
                await undoItem(job, n);
            }
            for (const kind of job.stored.unsettled ?? []) {
                await settleKind(deps, job, kind);
            }
        });
    };

    const putAway = async (job: LiveJob): Promise<void> => {
        jobs.delete(job.id);
        await store.remove(job.id);
        void tellEnded(job);
    };

    const tidied = async (): Promise<void> => {
        const over = [...jobs.values()].filter(isOver).toSorted((a, b) => (b.stored.endedAt ?? 0) - (a.stored.endedAt ?? 0));
        await Promise.all(over.filter((job, at) => at >= KEPT_JOBS || now() - (job.stored.endedAt ?? 0) > KEPT_MS).map(putAway));
    };

    return {
        views: () => [...jobs.values()].toSorted((a, b) => b.stored.startedAt - a.stored.startedAt).map(jobView),
        start: async (link, items, credentials) => {
            const busy = items.find(({ item }) => busyIn(item.id));
            if (busy !== undefined) {
                throw new CopyJobError(`${busy.item.label} is being copied already.`);
            }
            const wanted = items.filter(({ same }) => !same);
            const needs = wanted.reduce((sum, { item }) => sum + (item.bytes ?? 0), 0);
            const usable = await deps.room.usable(deps.workspaceRoot);
            if (needs > usable) {
                throw new DiskFullError(needs, usable);
            }
            const id = randomBytes(9).toString("hex");
            const line = deps.linkTo(link);
            // Asked before anything is written here: a source that says no, or does not answer, is told to the person who pressed.
            const { begun } =
                wanted.length === 0
                    ? { begun: [] }
                    : await oneLine(
                          line,
                          {
                              ask: "begin",
                              job: id,
                              credentials,
                              items: wanted.map(({ item }) => (item.of === undefined ? { id: item.id } : { id: item.id, of: item.of })),
                          },
                          BegunSchema,
                          AbortSignal.timeout(TELL_MS * 3),
                      );
            const there = new Set(begun);
            const stored: StoredJob = {
                from: link.from,
                link,
                credentials,
                begun: wanted.length > 0,
                phase: "running",
                startedAt: now(),
                updatedAt: now(),
                items: items
                    .toSorted((a, b) => deps.inventory.rankOf(a.item.id) - deps.inventory.rankOf(b.item.id))
                    .map(({ item, same }): StoredItem => {
                        if (same) {
                            return { ...item, phase: "done", undoable: false };
                        }
                        return there.has(item.id)
                            ? { ...item, phase: "waiting", undoable: false }
                            : { ...item, phase: "failed", undoable: false, error: "It is not on the other sandbox any more." };
                    }),
            };
            const job = liveJob(id, stored, line, store);
            jobs.set(id, job);
            await job.save();
            logger.info({ job: id, from: link.from.name, items: items.length, credentials }, "copies: a copy started");
            launch(
                job,
                numbersOf(job, undefined, (item) => !isEnded(item)),
            );
            void tidied().catch((error: unknown) => logger.warn({ err: error }, "copies: putting old copies away failed"));
            deps.changed();
            return jobView(job);
        },
        retry: async (id, ids) => {
            const job = found(id);
            if (job.cancelling || job.stored.phase === "cancelled") {
                throw new CopyJobError("This copy was stopped. Start a new one.");
            }
            const again = numbersOf(job, ids, ({ stored }) => stored.phase === "failed");
            if (again.length === 0) {
                return jobView(job);
            }
            for (const n of again) {
                const item = job.items[n];
                if (item !== undefined) {
                    delete item.stored.error;
                    delete item.stored.again;
                    item.stored.phase = "waiting";
                    item.progress = undefined;
                }
            }
            launch(job, again);
            await job.save();
            deps.changed();
            return jobView(job);
        },
        undo: async (id, ids) => {
            const job = found(id);
            const back = numbersOf(job, ids, ({ stored }) => stored.phase === "done" && stored.undoable);
            if (back.length > 0) {
                undoing(job, back);
                deps.changed();
            }
            return jobView(job);
        },
        cancel: async (id) => {
            const job = found(id);
            if (job.stored.endedAt === undefined && !job.cancelling) {
                job.cancelling = true;
                job.ending.abort(new CopyRefusal("The copy was stopped."));
                job.stored.note = "Stopping";
                // Something being put in place may take a moment to end cleanly; the state says when it has.
                await within(quiet(job), STOP_SHOWN_MS, undefined, { unref: true });
            }
            return jobView(job);
        },
        dismiss: async () => {
            const shown = [...jobs.values()].filter(
                (job) => job.stored.endedAt !== undefined && job.items.every((item) => isEnded(item) && item.stored.undoing !== true),
            );
            await Promise.all(
                shown.map(async (job) => {
                    // What it shows as done may still be tidying up behind it.
                    await quiet(job);
                    if (isOver(job)) {
                        await putAway(job);
                    }
                }),
            );
            deps.changed();
        },
        resume: async () => {
            for (const { id, ...stored } of await store.list()) {
                const job = liveJob(id, stored, deps.linkTo(stored.link), store);
                jobs.set(id, job);
                const halfUndone = numbersOf(job, undefined, (item) => item.stored.undoing === true);
                if (halfUndone.length > 0) {
                    undoing(job, halfUndone);
                }
                if (stored.endedAt === undefined) {
                    const left = numbersOf(job, undefined, (item) => !isEnded(item) && item.stored.undoing !== true);
                    logger.info({ job: id, left: left.length }, "copies: going on with a copy after a restart");
                    launch(job, left);
                } else if (stored.phase === "cancelled" || stored.items.every((item) => item.phase !== "failed")) {
                    void tellEnded(job);
                }
            }
            await tidied();
            deps.changed();
        },
        stop: async () => {
            const running = [...jobs.values()].filter((job) => job.work.size > 0);
            for (const job of running) {
                job.ending.abort(new Error("the daemon is stopping"));
            }
            await Promise.all(running.map(quiet));
        },
    };
};
