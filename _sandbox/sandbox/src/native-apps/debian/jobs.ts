import type { AppJob, AppMark } from "@intentic/sandbox-contract/schemas/native-apps";
import { SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { errorMessage } from "@intentic/base/errors";
import { opt } from "../../opt.js";
import { AppRefusal } from "../source.js";
import type { AptRun, AptRunner, CommandRunner } from "./apt.js";
import type { AptStatus } from "./apt-status.js";

/* THE LINUX APPS SOURCE'S INSTALLS AND REMOVALS, AS JOBS (2026-12-21). One at a time, since apt and dpkg take one lock:
   a second press waits `queued` behind the first. Each job's state is what GET /apps draws, kept here in memory so a
   reloaded page finds it still moving, and kept a while after it ends (a failure longer, for its Fix press). Every move
   publishes the `apps` domain, progress at most a few times a second.

   A cancel ends what can be ended cleanly: a job still queued at once, a download by stopping apt (dpkg has not
   touched the system yet). Once dpkg runs, stopping it would leave the package half set up, so the cancel waits for it
   to finish and then undoes it, as the job's own `undo` says. */

export const SOURCE = "debian";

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

// Thrown inside a job's work once it was cancelled; the runner reads it as the cancel, not a failure.
class Cancelled extends Error {
    constructor() {
        super("cancelled");
        this.name = "Cancelled";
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
    // What undoes the work after a cancel that came too late to stop it (dpkg had already started).
    readonly undo?: (context: JobContext) => Promise<void>;
    // Whether a cancel may stop it at all: a removal under way finishes.
    readonly cancellable?: boolean;
}

interface Running {
    job: AppJob;
    readonly spec: JobSpec;
    log: string;
    cancelled: boolean;
    stop: (() => void) | undefined;
    held: number;
    // Its work began: a cancel before that ends it at once, whatever its phase still says.
    started: boolean;
    endedAt: number | undefined;
}

export interface AppJobs {
    readonly start: (spec: JobSpec) => AppJob;
    // Every job still kept, oldest first; ended ones past their time are dropped here.
    readonly list: () => readonly AppJob[];
    readonly get: (id: string) => AppJob | undefined;
    readonly logOf: (id: string) => string | undefined;
    readonly cancel: (id: string) => Promise<void>;
    // Resolves once every job started so far has ended: for tests and for a removal that waits on an install.
    readonly idle: () => Promise<void>;
}

export interface JobsDeps {
    readonly apt: AptRunner;
    readonly command: CommandRunner;
    readonly publish: () => void;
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
        if (phaseChanged) {
            publishNow();
        } else {
            publishSoon();
        }
    };
    const end = (running: Running, moved: Partial<AppJob>): void => {
        running.endedAt = now();
        stamp(running, moved);
        publishNow();
        deps.ended?.(running.job);
    };
    return { deps, now, stamp, end };
};

const logTo = (running: Running, text: string): void => {
    running.log = `${running.log}${text.endsWith("\n") ? text : `${text}\n`}`.slice(-KEPT_LOG);
};

// `undoing`: the context an undo runs in, which a cancel no longer stops.
const contextOf = (book: Book, running: Running, undoing = false): JobContext => {
    const check = (): void => {
        if (!undoing && running.cancelled && running.held === 0) {
            throw new Cancelled();
        }
    };
    const watch = async (said: string, start: () => AptRun): Promise<{ code: number; output: string }> => {
        check();
        logTo(running, `$ ${said}`);
        const run = start();
        running.stop = run.stop;
        try {
            const ran = await run.done;
            logTo(running, ran.output);
            check();
            return ran;
        } finally {
            running.stop = undefined;
        }
    };
    return {
        move: (moved) => book.stamp(running, moved),
        log: (text) => logTo(running, text),
        check,
        apt: (args, onStatus = () => undefined) => watch(`apt-get ${args.join(" ")}`, () => book.deps.apt(args, onStatus)),
        command: (command, args, cwd) => watch(`${command} ${args.join(" ")}`, () => book.deps.command(command, args, cwd)),
        hold: async (work) => {
            running.held += 1;
            try {
                return await work();
            } finally {
                running.held -= 1;
            }
        },
    };
};

// After a cancel the work could not stop in time: undone, as the job says, then cancelled either way.
const undo = async (book: Book, running: Running): Promise<void> => {
    if (running.spec.undo !== undefined) {
        try {
            book.stamp(running, { detail: "Undoing what it had done", progress: undefined });
            await running.spec.undo(contextOf(book, running, true));
        } catch (error) {
            logTo(running, `undo failed: ${errorMessage(error)}`);
        }
    }
    book.end(running, { phase: "cancelled", progress: undefined, detail: undefined });
};

const run = async (book: Book, running: Running): Promise<void> => {
    if (running.cancelled) {
        return;
    }
    running.started = true;
    const context = contextOf(book, running);
    try {
        const made = await running.spec.work(context);
        context.check();
        book.end(running, { phase: "done", progress: undefined, ...opt("key", made?.key ?? running.job.key), detail: made?.detail });
    } catch (error) {
        if (error instanceof Cancelled || running.cancelled) {
            await undo(book, running);
            return;
        }
        const output = error instanceof JobFailure ? error.output : "";
        if (output !== "") {
            logTo(running, output);
        }
        logTo(running, `failed: ${errorMessage(error)}`);
        book.end(running, { phase: "failed", progress: undefined, detail: undefined, error: errorMessage(error).slice(0, 500), fixable: true });
    }
};

const cancel = (book: Book, running: Running): void => {
    const { phase } = running.job;
    if (phase === "done" || phase === "failed" || phase === "cancelled" || running.cancelled) {
        return;
    }
    if (!running.started) {
        running.cancelled = true;
        book.end(running, { phase: "cancelled" });
        return;
    }
    if (running.spec.cancellable === false) {
        throw new AppRefusal("refused", `Removing ${running.job.name} is under way and finishes: it cannot be stopped halfway.`);
    }
    running.cancelled = true;
    book.stamp(running, { detail: running.held > 0 ? "Stopping once the package manager is done" : "Stopping" });
    if (running.held === 0) {
        running.stop?.();
    }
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

export const createJobs = (deps: JobsDeps): AppJobs => {
    const book = createBook(deps);
    const jobs = new Map<string, Running>();
    let sequence = 0;
    let queue: Promise<void> = Promise.resolve();

    const prune = (): void => {
        const at = book.now();
        for (const [id, running] of jobs) {
            const keep = running.job.phase === "failed" ? KEEP_FAILED_MS : KEEP_ENDED_MS;
            if (running.endedAt !== undefined && at - running.endedAt > keep) {
                jobs.delete(id);
            }
        }
    };

    return {
        start: (spec) => {
            sequence += 1;
            const job = newJob(spec, `apt-${book.now().toString(36)}-${sequence.toString(36)}`, new Date(book.now()).toISOString());
            const running: Running = { job, spec, log: "", cancelled: false, stop: undefined, held: 0, started: false, endedAt: undefined };
            jobs.set(job.id, running);
            queue = queue.then(() => run(book, running));
            book.deps.publish();
            return job;
        },
        list: () => {
            prune();
            return [...jobs.values()].map((running) => running.job);
        },
        get: (id) => jobs.get(id)?.job,
        logOf: (id) => jobs.get(id)?.log,
        cancel: async (id) => {
            const running = jobs.get(id);
            if (running === undefined) {
                throw new AppRefusal("unknown", "That install is not under way here any more.");
            }
            cancel(book, running);
        },
        idle: async () => {
            // Settles once the queue that existed at the call has drained, and any job those queued meanwhile.
            let seen: Promise<void> | undefined;
            while (seen !== queue) {
                seen = queue;
                await queue;
            }
        },
    };
};
