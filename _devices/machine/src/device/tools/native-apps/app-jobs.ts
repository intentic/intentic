import { randomBytes } from "node:crypto";
import { errorMessage } from "@intentic/base/errors";
import { type CancelAnswer, createJobQueue, type JobSteps } from "@intentic/base/job-queue";
import { runBounded } from "@intentic/base/process";
import type { DeviceAppJob, DeviceAppJobRead } from "@intentic/sandbox-contract/schemas/device-apps";
import { APP_JOB_LOG_LINES } from "@intentic/sandbox-contract/schemas/device-apps";
import { cleanLine, isProgressLine, type JobChange, JobFailure, type JobIo, type JobPlan, type StepOptions, type StepOutcome } from "./managers.js";

/* THE INSTALLS AND REMOVALS UNDER WAY ON THIS COMPUTER (2026-12-21), one at a time and cancelled as the sandbox's own
   are (@intentic/base/job-queue): a command that `finishes` is not stopped once the job's phase is `install`. A job keeps
   its phase, its progress and the tail of what its commands printed (`app_job` answers it), and is forgotten an hour
   after it ends, or with the agent. Its plan comes from managers.ts; when it ends, `ended` tells native-apps.ts, which
   reads the apps again and remembers which app an install made. */

// What a job's commands are run with: one command, its lines handed over as they come, the signal ending it.
export type StepRunner = (
    command: string,
    args: readonly string[],
    options: Pick<StepOptions, "env" | "stopsOnEof" | "timeoutMs"> & { readonly signal: AbortSignal; readonly onLine: (line: string) => void },
) => Promise<Omit<StepOutcome, "lines">>;

// Lines are split on carriage returns too: a progress bar redraws itself with `\r`.
const splitter = (onLine: (line: string) => void) => {
    let rest = "";
    return {
        write: (chunk: Buffer): void => {
            const parts = (rest + chunk.toString("utf8")).split(/\r\n|\r|\n/);
            rest = parts.pop() ?? "";
            parts.forEach(onLine);
        },
        end: (): void => {
            if (rest !== "") {
                onLine(rest);
            }
            rest = "";
        },
    };
};

const machineStepRunner: StepRunner = async (command, args, options) => {
    const out = splitter(options.onLine);
    const err = splitter(options.onLine);
    const result = await runBounded(command, args, {
        env: options.env,
        signal: options.signal,
        stopsOnEof: options.stopsOnEof,
        timeoutMs: options.timeoutMs,
        maxOutput: 64_000,
        onSpawn: (child) => {
            child.stdout?.on("data", out.write);
            child.stderr?.on("data", err.write);
        },
    });
    out.end();
    err.end();
    return { exitCode: result.exitCode, spawnError: result.spawnError, aborted: result.aborted, timedOut: result.timedOut };
};

// How often a step's `look` is asked while it runs.
const LOOK_EVERY_MS = 2_000;
// How long an ended job stays listed.
const KEPT_MS = 60 * 60_000;
// The most log lines kept per job; app_job answers the last APP_JOB_LOG_LINES.
const LOG_KEPT = 1_000;

export interface JobStart {
    readonly op: DeviceAppJob["op"];
    readonly name: string;
    readonly listing?: string | undefined;
    readonly package?: DeviceAppJob["package"];
    readonly app?: string | undefined;
    readonly plan: JobPlan;
    // Takes out what the plan put in, after a cancel that came too late to stop it; a removal has none, and finishes.
    readonly undo?: JobPlan | undefined;
}

interface Held {
    job: DeviceAppJob;
    readonly log: string[];
}

export interface AppJobs {
    readonly start: (start: JobStart) => DeviceAppJob;
    readonly list: () => DeviceAppJob[];
    readonly read: (id: string) => DeviceAppJobRead | undefined;
    readonly cancel: (id: string) => CancelAnswer;
    // Settles once every job started so far has ended, for tests and a clean exit.
    readonly idle: () => Promise<void>;
}

export interface AppJobsDeps {
    readonly runner?: StepRunner | undefined;
    readonly now?: () => number;
    // Told of a job that ended, done or not, before the next one starts; what it answers is laid over the job (the app an
    // install made).
    readonly ended?: (job: DeviceAppJob) => Promise<Partial<Pick<DeviceAppJob, "app">> | undefined>;
}

const ENDED: ReadonlySet<DeviceAppJob["phase"]> = new Set(["done", "failed", "cancelled"]);

// The job with a change laid over it; the same job, its time included, when the change changes nothing: the sandbox
// reads a moved job as news.
const changed = (before: DeviceAppJob, change: JobChange, stamp: () => string): DeviceAppJob => {
    const job: DeviceAppJob = { ...before };
    if (change.phase !== undefined && !ENDED.has(job.phase)) {
        job.phase = change.phase;
    }
    if (change.waiting === null) {
        delete job.waiting;
        if (job.phase === "waiting") {
            job.phase = "install";
        }
    } else if (change.waiting !== undefined) {
        job.waiting = change.waiting;
        job.phase = "waiting";
    }
    if (change.progress === null) {
        delete job.progress;
    } else if (change.progress !== undefined) {
        job.progress = change.progress.total === undefined ? { done: change.progress.done } : { done: change.progress.done, total: change.progress.total };
    }
    if (change.detail === null) {
        delete job.detail;
    } else if (change.detail !== undefined) {
        job.detail = change.detail.slice(0, 120);
    }
    return JSON.stringify(job) === JSON.stringify(before) ? before : { ...job, updatedAt: stamp() };
};

// A progress bar redraws itself many times a second: the log keeps the newest of a run of them.
const logLine = (log: string[], line: string): void => {
    if (line === "") {
        return;
    }
    if (isProgressLine(line) && log.length > 0 && isProgressLine(log.at(-1) ?? "")) {
        log[log.length - 1] = line;
    } else {
        log.push(line);
    }
    if (log.length > LOG_KEPT) {
        log.splice(0, log.length - LOG_KEPT);
    }
};

// What a plan runs its commands through: each command's lines logged, read for the job's moves, and handed back.
const jobIo = (one: Held, runner: StepRunner, steps: JobSteps, set: (change: JobChange) => void): JobIo => ({
    set,
    note: (line) => logLine(one.log, line),
    run: async (command: string, args: readonly string[], options: StepOptions): Promise<StepOutcome> => {
        const lines: string[] = [];
        logLine(one.log, `> ${[command, ...args].join(" ")}`);
        let looking: ReturnType<typeof setInterval> | undefined;
        let release: (() => void) | undefined;
        const holdWhileInstalling = (): void => {
            if (options.finishes === true && one.job.phase === "install") {
                release ??= steps.hold();
            } else {
                release?.();
                release = undefined;
            }
        };
        const apply = (change: JobChange): void => {
            set(change);
            holdWhileInstalling();
        };
        holdWhileInstalling();
        const look = options.look;
        if (look !== undefined) {
            // allow(product-polling): Windows says nothing when its administrator prompt opens; consent.exe running is the only sign, looked at while one command of an install runs
            looking = setInterval(() => {
                void look().then(
                    (change) => change !== undefined && apply(change),
                    () => undefined,
                );
            }, LOOK_EVERY_MS);
        }
        try {
            const outcome = await runner(command, args, {
                env: options.env,
                signal: steps.signal,
                stopsOnEof: options.stopsOnEof,
                timeoutMs: options.timeoutMs,
                onLine: (raw) => {
                    const line = cleanLine(raw);
                    logLine(one.log, line);
                    if (line !== "" && !isProgressLine(line)) {
                        lines.push(line);
                    }
                    const change = line === "" ? undefined : options.read?.(line);
                    if (change !== undefined) {
                        apply(change);
                    }
                },
            });
            return { ...outcome, lines };
        } finally {
            clearInterval(looking);
            release?.();
        }
    },
});

const queuedJob = (start: JobStart, at: string): DeviceAppJob => {
    const job: DeviceAppJob = { id: `job-${randomBytes(5).toString("hex")}`, op: start.op, name: start.name, phase: "queued", startedAt: at, updatedAt: at };
    if (start.listing !== undefined) {
        job.listing = start.listing;
    }
    if (start.package !== undefined) {
        job.package = start.package;
    }
    if (start.app !== undefined) {
        job.app = start.app;
    }
    return job;
};

export const createAppJobs = (deps: AppJobsDeps = {}): AppJobs => {
    const runner = deps.runner ?? machineStepRunner;
    const now = deps.now ?? Date.now;
    const queue = createJobQueue<Held>({ keepMs: () => KEPT_MS, now });

    const stamp = (): string => new Date(now()).toISOString();
    const apply = (one: Held, change: JobChange): void => {
        one.job = changed(one.job, change, stamp);
    };

    const finish = async (one: Held, phase: "done" | "failed" | "cancelled", error?: string): Promise<void> => {
        apply(one, phase === "done" ? { waiting: null, progress: null } : { waiting: null });
        one.job = { ...one.job, phase, updatedAt: stamp() };
        if (error !== undefined) {
            one.job.error = error.slice(0, 500);
        }
        try {
            const laid = await deps.ended?.(one.job);
            if (laid !== undefined) {
                one.job = { ...one.job, ...laid };
            }
        } catch {
            // allow(silent-catch): the job ended as it did; what reads the apps again after it is told next time
        }
    };

    return {
        start: (start) => {
            const job = queuedJob(start, stamp());
            const one: Held = { job, log: [] };
            const io = (steps: JobSteps): JobIo => jobIo(one, runner, steps, (change) => apply(one, change));
            const { undo } = start;
            queue.add({
                id: job.id,
                job: one,
                run: async (steps) => {
                    apply(one, { phase: "install" });
                    await start.plan(io(steps));
                },
                undo: undo && (async (steps) => await undo(io(steps))),
                ended: async (ending) => {
                    if (ending.how === "failed") {
                        const message = ending.error instanceof JobFailure ? ending.error.message : `It stopped: ${errorMessage(ending.error)}`;
                        logLine(one.log, message);
                        await finish(one, "failed", message);
                        return;
                    }
                    if (ending.how === "cancelled" && ending.undoFailed !== undefined) {
                        logLine(one.log, `It was installed before it could be stopped, and could not be taken out again: ${ending.undoFailed}`);
                    }
                    await finish(one, ending.how);
                },
            });
            return job;
        },
        list: () => queue.list().map((one) => one.job),
        read: (id) => {
            const one = queue.get(id);
            return one === undefined ? undefined : { ...one.job, log: one.log.slice(-APP_JOB_LOG_LINES) };
        },
        cancel: (id) => {
            const answer = queue.cancel(id);
            const one = queue.get(id);
            if (one !== undefined && answer === "waiting") {
                apply(one, { detail: "Stopping once its installer is done" });
            }
            return answer;
        },
        idle: queue.idle,
    };
};
