import type { CopyJob, CopyJobItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { opt } from "../../../opt.js";
import type { JobStore, StoredItem, StoredJob } from "./job-store.js";
import type { CopyLink } from "./link.js";

// A copy in memory: what is on the disk of it (job-store.ts), and what moves too fast to be written there.

type Writable<T> = { -readonly [K in keyof T]: T[K] };

export interface LiveItem {
    stored: Writable<StoredItem>;
    progress: CopyJobItem["progress"];
    detail: string | undefined;
}

export interface LiveJob {
    readonly id: string;
    readonly stored: Writable<Omit<StoredJob, "items">>;
    readonly items: LiveItem[];
    readonly link: CopyLink;
    // Ends everything of it that is running: the copy was stopped (`cancelling`), or this daemon is on its way out.
    readonly ending: AbortController;
    cancelling: boolean;
    // What is running of it now, each with what follows from its end; the job ends when none is left.
    running: number;
    readonly work: Set<Promise<void>>;
    // While the source does not answer: resolved once it does.
    outage: Promise<void> | undefined;
    // Why the source reads nothing more to this copy, once it said so.
    refused: string | undefined;
    readonly save: () => Promise<void>;
}

export const isEnded = (item: LiveItem): boolean => ["done", "failed", "cancelled", "undone"].includes(item.stored.phase);
/** How many of a job's items went in so far. */
export const placedIn = (job: Pick<LiveJob, "items">): number => Math.max(0, ...job.items.map(({ stored }) => stored.order ?? 0));
/** Nothing of it moves any more, so it can be put away. */
export const isOver = (job: LiveJob): boolean => job.stored.endedAt !== undefined && job.work.size === 0;

// Writes a job whole, one write at a time: whoever asks while one is going shares the next, so a hundred items ending
// together are two writes.
const saver = (write: () => Promise<void>): (() => Promise<void>) => {
    let writing: Promise<void> | undefined;
    let next: Promise<void> | undefined;
    const begin = (): Promise<void> => {
        const now = write().finally(() => {
            if (writing === now) {
                writing = undefined;
            }
        });
        writing = now;
        return now;
    };
    return () => {
        if (writing === undefined) {
            return begin();
        }
        next ??= writing
            .catch(() => undefined)
            .then(() => {
                next = undefined;
                return begin();
            });
        return next;
    };
};

export const liveJob = (id: string, stored: StoredJob, link: CopyLink, store: Pick<JobStore, "write">): LiveJob => {
    const { items, ...rest } = stored;
    const job: LiveJob = {
        id,
        stored: { ...rest },
        items: items.map((item) => ({ stored: { ...item }, progress: undefined, detail: undefined })),
        link,
        ending: new AbortController(),
        cancelling: false,
        running: 0,
        work: new Set(),
        outage: undefined,
        refused: undefined,
        save: saver(async () => {
            // Copied, since the store freezes what it is handed.
            await store.write(id, structuredClone({ ...job.stored, items: job.items.map((item) => item.stored) }));
        }),
    };
    return job;
};

// What an item weighs and how much of that is here, for the sum the job shows.
const weightOf = ({ stored, progress }: LiveItem): { readonly done: number; readonly total: number | undefined } => {
    const total = progress?.total ?? stored.bytes;
    if (stored.phase === "done" || stored.phase === "undone" || stored.staged === true) {
        return { done: total ?? 0, total: total ?? 0 };
    }
    return { done: progress?.done ?? 0, total };
};

const DETAIL_MAX = 200;

const itemView = (item: LiveItem): CopyJobItem => {
    const { id, kind, label, mark, phase, error, next, undoable, app } = item.stored;
    return {
        id,
        kind,
        label,
        phase,
        undoable,
        ...opt("mark", mark),
        ...opt("progress", item.progress),
        ...opt("detail", item.detail?.slice(0, DETAIL_MAX)),
        // One that waits to be tried again has not failed yet.
        ...opt("error", phase === "waiting" ? undefined : error),
        ...opt("next", next),
        ...opt("app", app),
    };
};

export const jobView = (job: LiveJob): CopyJob => {
    const { from, phase, note, startedAt, updatedAt, endedAt } = job.stored;
    // One stopped or failed weighs nothing any more: the bar is of what still comes.
    const weights = job.items.filter((item) => item.stored.phase !== "cancelled" && item.stored.phase !== "failed").map(weightOf);
    const total = weights.reduce<number | undefined>(
        (sum, weight) => (sum === undefined || weight.total === undefined ? undefined : sum + weight.total),
        0,
    );
    return {
        id: job.id,
        from,
        phase,
        ...opt("note", note),
        items: job.items.map(itemView),
        progress: { done: Math.round(weights.reduce((sum, weight) => sum + weight.done, 0)), ...opt("total", total) },
        startedAt,
        updatedAt,
        ...opt("endedAt", endedAt),
    };
};
