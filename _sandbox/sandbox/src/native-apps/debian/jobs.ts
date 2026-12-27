import type { AppJob, AppMark } from "@intentic/sandbox-contract/schemas/native-apps";
import { SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { errorMessage } from "@intentic/base/errors";
import { createJobQueue, type JobEnding, type JobSteps } from "@intentic/base/job-queue";
import { opt } from "../../opt.js";
import { AppRefusal } from "../source.js";
import type { AptRun, AptRunner, CommandRunner, Downloader } from "./apt.js";
import type { AptStatus } from "./apt-status.js";

/* THE LINUX APPS SOURCE'S INSTALLS AND REMOVALS, AS JOBS (2026-12-21), one at a time and cancelled as the shared queue
   does it (@intentic/base/job-queue). Each job's state is what GET /apps draws, kept here in memory so a reloaded page
   finds it still moving, and kept a while after it ends (a failure longer, for its Fix press). Every move publishes the
   `apps` domain, progress at most a few times a second. */

export const SOURCE = "debian";

const ENDED: ReadonlySet<AppJob["phase"]> = new Set(["done", "failed", "cancelled"]);

// How long an ended job stays in GET /apps: a finished one long enough to be seen, a failed one long enough to be fixed.
const KEEP_ENDED_MS = 2 * 60_000;
const KEEP_FAILED_MS = 30 * 60_000;
// Progress publishes at most this often; a phase change at once.
const PUBLISH_EVERY_MS = 400;
// A job's log, kept for the agent a Fix press starts.
const KEPT_LOG = 64 * 1024;

/** A job's step that failed, in the owner's words, with apt's output for the log. */
export class JobFailure extends Error {
    constructor(
        message: string,
        readonly output: string = "",
    ) {
        super(message);
        this.name = "JobFailure";
    }
}

type JobMove = Partial<Pick<AppJob, "phase" | "progress" | "detail" | "key" | "window">>;

export interface JobContext {
    // Moves the job on: its phase, its progress, the words beside it. Absent fields stay; `progress: undefined` clears.
    readonly move: (moved: JobMove) => void;
    readonly log: (text: string) => void;
    // One apt-get call, stopped by a cancel. Throws once the job was cancelled, before or during the call.
    readonly apt: (args: readonly string[], onStatus?: (status: AptStatus) => void) => Promise<{ readonly code: number; readonly output: string }>;
    // Any other program, stopped by a cancel the same way.
    readonly command: (command: string, args: readonly string[], cwd: string) => Promise<{ readonly code: number; readonly output: string }>;
    // A file fetched to `dest`, its bytes the job's progress; stopped by a cancel.
    readonly download: (url: string, dest: string) => Promise<void>;
    // A stretch a cancel waits out instead of stopping (dpkg at work); the cancel is acted on after it.
    readonly hold: <T>(work: () => Promise<T>) => Promise<T>;
    // Throws if the job was cancelled: called between steps.
    readonly check: () => void;
}

export interface JobSpec {
    readonly op: AppJob["op"];
    readonly name: string;
    readonly mark: AppMark;
    readonly listing?: string | undefined;
    readonly key?: string | undefined;
    // What the job does; answers the key of the app it made, where it made one.
    readonly work: (context: JobContext) => Promise<{ readonly key?: string | undefined; readonly detail?: string | undefined } | void>;
    // What undoes the work after a cancel that came too late to stop it (dpkg had already started). Absent, a cancel is
    // refused while the job holds.
    readonly undo?: (context: JobContext) => Promise<void>;
}

interface Running {
    job: AppJob;
    readonly spec: JobSpec;
    log: string;
    // Whoever follows it (`AppJobs.follow`), told of every move.
    readonly followers: Set<(job: AppJob) => void>;
}

export interface AppJobs {
    readonly start: (spec: JobSpec) => AppJob;
    // Every job still kept, oldest first; ended ones past their time are dropped here.
    readonly list: () => readonly AppJob[];
    readonly get: (id: string) => AppJob | undefined;
    readonly logOf: (id: string) => string | undefined;
    readonly cancel: (id: string) => Promise<void>;
    // Tells `moved` how the job stands now and at every move, and settles with it once it has ended, whichever way.
    readonly follow: (id: string, moved: (job: AppJob) => void) => Promise<AppJob>;
    // Resolves once every job started so far has ended: for tests and for a removal that waits on an install.
    readonly idle: () => Promise<void>;
}

export interface JobsDeps {
    readonly apt: AptRunner;
    readonly command: CommandRunner;
    readonly download: Downloader;
    readonly publish: () => void;
    // Counts a job as work under way until its release, so an automatic restart cannot cut dpkg halfway.
    readonly hold: (label: string) => () => void;
    readonly now?: () => number;
    // Told when a job ends, whatever way: the source forgets what it computed about the packages then.
    readonly ended?: (job: AppJob) => void;
}

// What every job's steps share: the clock, and how a move is stamped on a job and published.
interface Book {
    readonly deps: JobsDeps;
    readonly now: () => number;
    readonly stamp: (running: Running, moved: Partial<AppJob>) => void;
    readonly end: (running: Running, moved: Partial<AppJob>) => void;
}

const createBook = (deps: JobsDeps): Book => {
    const now = deps.now ?? Date.now;
    let lastPublish = 0;
    let publishTimer: ReturnType<typeof setTimeout> | undefined;
    const publishNow = (): void => {
        clearTimeout(publishTimer);
        publishTimer = undefined;
        lastPublish = now();
        deps.publish();
    };
    const publishSoon = (): void => {
        const wait = lastPublish + PUBLISH_EVERY_MS - now();
        if (wait <= 0) {
            publishNow();
        } else {
            publishTimer ??= setTimeout(publishNow, wait);
        }
    };
    const stamp = (running: Running, moved: Partial<AppJob>): void => {
        const phaseChanged = moved.phase !== undefined && moved.phase !== running.job.phase;
        const next: AppJob = { ...running.job, ...moved, updatedAt: new Date(now()).toISOString() };
        // `progress: undefined` given on purpose clears it, as does a move to a phase that counts nothing.
        if ("progress" in moved && moved.progress === undefined) {
            delete next.progress;
        }
        if ("detail" in moved && moved.detail === undefined) {
            delete next.detail;
        }
        running.job = next;
        for (const tell of running.followers) {
            tell(next);
        }
        if (phaseChanged) {
            publishNow();
        } else {
            publishSoon();
        }
    };
    const end = (running: Running, moved: Partial<AppJob>): void => {
        stamp(running, moved);
        publishNow();
        deps.ended?.(running.job);
    };
    return { deps, now, stamp, end };
};

const logTo = (running: Running, text: string): void => {
    running.log = `${running.log}${text.endsWith("\n") ? text : `${text}\n`}`.slice(-KEPT_LOG);
};

const contextOf = (book: Book, running: Running, steps: JobSteps): JobContext => {
    const check = (): void => steps.signal.throwIfAborted();
    const watch = async (said: string, start: () => AptRun): Promise<{ code: number; output: string }> => {
        check();
        logTo(running, `$ ${said}`);
        const run = start();
        steps.signal.addEventListener("abort", run.stop, { once: true });
        try {
            const ran = await run.done;
            logTo(running, ran.output);
            check();
            return ran;
        } finally {
            steps.signal.removeEventListener("abort", run.stop);
        }
    };
    return {
        move: (moved) => book.stamp(running, moved),
        log: (text) => logTo(running, text),
        check,
        apt: (args, onStatus = () => undefined) => watch(`apt-get ${args.join(" ")}`, () => book.deps.apt(args, onStatus)),
        command: (command, args, cwd) => watch(`${command} ${args.join(" ")}`, () => book.deps.command(command, args, cwd)),
        download: async (url, dest) => {
            check();
            logTo(running, `download ${url}`);
            await book.deps.download(url, dest, {
                signal: steps.signal,
                onProgress: (done, total) => book.stamp(running, { progress: { done, ...opt("total", total > 0 ? total : undefined) } }),
            });
            check();
        },
        hold: async (work) => {
            const release = steps.hold();
            try {
                return await work();
            } finally {
                release();
            }
        },
    };
};

const endedAs = (book: Book, running: Running, made: Awaited<ReturnType<JobSpec["work"]>>, ending: JobEnding): void => {
    if (ending.how === "done") {
        book.end(running, { phase: "done", progress: undefined, ...opt("key", made?.key ?? running.job.key), detail: made?.detail });
        return;
    }
    if (ending.how === "cancelled") {
        if (ending.undoFailed !== undefined) {
            logTo(running, `undo failed: ${ending.undoFailed}`);
        }
        book.end(running, { phase: "cancelled", progress: undefined, detail: undefined });
        return;
    }
    const { error } = ending;
    if (error instanceof JobFailure && error.output !== "") {
        logTo(running, error.output);
    }
    logTo(running, `failed: ${errorMessage(error)}`);
    book.end(running, { phase: "failed", progress: undefined, detail: undefined, error: errorMessage(error).slice(0, 500), fixable: true });
};

const newJob = (spec: JobSpec, id: string, at: string): AppJob => ({
    id,
    op: spec.op,
    place: SANDBOX_PLACE,
    source: SOURCE,
    ...opt("listing", spec.listing),
    ...opt("key", spec.key),
    name: spec.name,
    mark: spec.mark,
    phase: "queued",
    fixable: false,
    startedAt: at,
    updatedAt: at,
});

// A later try at what failed, which is what there is to see of the two.
const sameWork = (failed: AppJob, later: AppJob): boolean =>
    failed.op === later.op && failed.name === later.name && failed.key === later.key && failed.listing === later.listing;

export const createJobs = (deps: JobsDeps): AppJobs => {
    const book = createBook(deps);
    const queue = createJobQueue<Running>({ keepMs: ({ job }) => (job.phase === "failed" ? KEEP_FAILED_MS : KEEP_ENDED_MS), now: book.now });
    let sequence = 0;

    return {
        start: (spec) => {
            sequence += 1;
            const job = newJob(spec, `apt-${book.now().toString(36)}-${sequence.toString(36)}`, new Date(book.now()).toISOString());
            const running: Running = { job, spec, log: "", followers: new Set() };
            const release = book.deps.hold(`${spec.op === "install" ? "installing" : "removing"} ${spec.name}`);
            const { undo } = spec;
            let made: Awaited<ReturnType<JobSpec["work"]>>;
            queue.add({
                id: job.id,
                job: running,
                run: async (steps) => {
                    made = await spec.work(contextOf(book, running, steps));
                },
                undo:
                    undo &&
                    (async (steps) => {
                        book.stamp(running, { detail: "Undoing what it had done", progress: undefined });
                        await undo(contextOf(book, running, steps));
                    }),
                ended: (ending) => {
                    try {
                        endedAs(book, running, made, ending);
                    } finally {
                        release();
                    }
                },
            });
            book.deps.publish();
            return job;
        },
        list: () => {
            const jobs = queue.list().map((running) => running.job);
            return jobs.filter((job, at) => job.phase !== "failed" || !jobs.slice(at + 1).some((later) => sameWork(job, later)));
        },
        get: (id) => queue.get(id)?.job,
        logOf: (id) => queue.get(id)?.log,
        follow: (id, moved) =>
            new Promise((resolve, reject) => {
                const running = queue.get(id);
                if (running === undefined) {
                    reject(new AppRefusal("unknown", "That install is not under way here any more."));
                    return;
                }
                const tell = (job: AppJob): void => {
                    moved(job);
                    if (ENDED.has(job.phase)) {
                        running.followers.delete(tell);
                        resolve(job);
                    }
                };
                running.followers.add(tell);
                tell(running.job);
            }),
        cancel: async (id) => {
            const running = queue.get(id);
            if (running === undefined) {
                throw new AppRefusal("unknown", "That install is not under way here any more.");
            }
            const answer = queue.cancel(id);
            if (answer === "refused") {
                throw new AppRefusal("refused", `Removing ${running.job.name} is under way and finishes: it cannot be stopped halfway.`);
            }
            if (answer === "waiting" || answer === "stopping") {
                book.stamp(running, { detail: answer === "waiting" ? "Stopping once the package manager is done" : "Stopping" });
            }
        },
        idle: queue.idle,
    };
};
