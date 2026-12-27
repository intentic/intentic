import type { CopyJob, CopyJobItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";

// WHERE A COPY STANDS, as the copy page tells it: what is moving, what waits for the person, what is done. Pure.

export interface JobView {
    /** Moving now: copied over, or being put in place. */
    readonly active: readonly CopyJobItem[];
    readonly failed: readonly CopyJobItem[];
    /** In, with one thing left for the person. */
    readonly left: readonly CopyJobItem[];
    readonly waiting: readonly CopyJobItem[];
    /** In, with nothing left to do. */
    readonly done: readonly CopyJobItem[];
    /** Stopped before they were copied, or put back since. */
    readonly out: readonly CopyJobItem[];
    /** How many are settled either way, of `total`. */
    readonly settled: number;
    readonly total: number;
}

export const jobView = (job: CopyJob): JobView => {
    const phase = (...phases: CopyJobItem[`phase`][]): readonly CopyJobItem[] => job.items.filter((item) => phases.includes(item.phase));
    const active = phase(`copying`, `setting-up`);
    const waiting = phase(`waiting`);
    const arrived = phase(`done`);
    return {
        active,
        failed: phase(`failed`),
        left: arrived.filter((item) => item.next !== undefined),
        waiting,
        done: arrived.filter((item) => item.next === undefined),
        out: phase(`cancelled`, `undone`),
        settled: job.items.length - active.length - waiting.length,
        total: job.items.length,
    };
};

/** Whether it still goes on, held up or not. */
export const jobGoing = (job: CopyJob): boolean => job.phase === `running` || job.phase === `paused`;

/** 0..100 by what has travelled, or by how many are in while no total is known. */
export const jobPercent = (job: CopyJob): number => {
    const { done, total } = job.progress;
    if (total !== undefined && total > 0) {
        return Math.min(100, Math.round((done / total) * 100));
    }
    const { settled, total: count } = jobView(job);
    return count === 0 ? 0 : Math.round((settled / count) * 100);
};

export const itemPercent = (item: CopyJobItem): number | undefined => {
    const { done, total } = item.progress ?? { done: 0 };
    return total === undefined || total === 0 ? undefined : Math.min(100, Math.round((done / total) * 100));
};

/** The copy the page shows: the one that goes on, else the newest that ended and is not put away. */
export const currentJob = (jobs: readonly CopyJob[]): CopyJob | undefined => jobs.find(jobGoing) ?? jobs[0];

/** When the last copy ended, which is when what is here last changed by one. */
export const lastEnded = (jobs: readonly CopyJob[]): number => Math.max(0, ...jobs.map((job) => job.endedAt ?? 0));
