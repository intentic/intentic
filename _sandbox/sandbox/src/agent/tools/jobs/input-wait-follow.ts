import { join } from "node:path";
import { outsideLogContext } from "../../../logger.js";
import { type InputWait, inputWaitOf, type RunStillness, type RunToSample, sampleRuns, stillnessAfter } from "./input-wait.js";
import { jobRunnerPids } from "./job-processes.js";
import { removeRunFile, replaceRunFile, runDirThere, runFileThere } from "./run-files.js";

// The runs the daemon is watching for an input wait (input-wait.ts says how one is told), by capture dir: every agent
// command still in its pane (agent-terminals.ts follows a foreground call until it returns) and every background job
// (background-jobs.ts follows it until it ends). One clock looks at all of them, and only while there are any.
//
// What a finding reaches: the marker file beside the capture, which bin/tmux-run returns a foreground call on instead of
// holding it to its soft timeout; and each follower's listener, which the job's card, a parked `wait` and the turn's
// ending read.

/** Beside a run's capture: present while the run is waiting for input, holding what is waiting. bin/tmux-run reads it. */
export const INPUT_WAIT_FILE = "input-wait";

// How often every followed run is looked at, in ms.
const LOOK_MS = 2_000;

// A run younger than this is not looked at: nearly every command is over before then, and a prompt is not a prompt
// until INPUT_WAIT_MS of stillness anyway.
const SETTLE_MS = 3_000;

// A run past LONG_RUN_MS is a job nobody is held by, so it is looked at every LONG_LOOK_MS: a look reads every process on
// the machine, 25 ms of CPU among 380 of them (2026-12-22), and one dev server or watch had it taken every two seconds
// for as long as it ran. One found waiting is looked at every time again, so an answer clears its marker at once.
const LONG_RUN_MS = 60_000;
const LONG_LOOK_MS = 10_000;

type Listener = (wait: InputWait | undefined) => void;

interface Followed {
    readonly since: number;
    readonly listeners: Set<Listener>;
    // The conversation the run belongs to, from the first follower that names it: what the log says stalled, since the
    // clock that finds it runs on behalf of nobody (arm).
    owner: string | undefined;
    leader: number | undefined;
    lookedAt: number | undefined;
    stillness: RunStillness | undefined;
    wait: InputWait | undefined;
}

/** Whether a followed run is to be looked at now. */
export const lookDue = ({ since, lookedAt, wait }: Pick<Followed, "since" | "lookedAt" | "wait">, now: number): boolean => {
    if (now - since < SETTLE_MS) {
        return false;
    }
    // Half a tick of slack, or a clock a millisecond early would put a long run's look off by a whole one.
    return wait !== undefined || lookedAt === undefined || now - since < LONG_RUN_MS || now - lookedAt >= LONG_LOOK_MS - LOOK_MS / 2;
};

const followed = new Map<string, Followed>();
let clock: NodeJS.Timeout | undefined;
let looking = false;
type StartedListener = (dir: string, wait: InputWait, owner: string | undefined) => void;
let started: StartedListener | undefined;

/** Told of each run the moment it is found waiting for input, and whose it is: the daemon's log, so the record says what stalled. */
export const onInputWaitStarted = (listener: StartedListener | undefined): void => {
    started = listener;
};

const same = (left: InputWait | undefined, right: InputWait | undefined): boolean =>
    left === right || (left !== undefined && right !== undefined && left.pid === right.pid && left.since === right.since);

/** What is waiting, as the marker and the agent's note name it. */
export const inputWaitWords = (wait: InputWait): string => `${wait.program} (pid ${String(wait.pid)})`;

// The marker tmux-run reads, written whole or taken away; a dir the tmp sweep already took has nothing to mark.
const mark = async (dir: string, wait: InputWait | undefined): Promise<void> => {
    try {
        await (wait === undefined ? removeRunFile(dir, INPUT_WAIT_FILE) : replaceRunFile(dir, INPUT_WAIT_FILE, `${inputWaitWords(wait)}\n`));
    } catch {
        // the run's dir is gone with the run, so there is no reader left for the marker.
    }
};

// Answers once the marker says so too.
const settle = (dir: string, entry: Followed, wait: InputWait | undefined): Promise<void> => {
    if (same(entry.wait, wait)) {
        return Promise.resolve();
    }
    const began = entry.wait === undefined && wait !== undefined;
    entry.wait = wait;
    const marked = mark(dir, wait);
    if (began && wait !== undefined) {
        started?.(dir, wait, entry.owner);
    }
    for (const listener of entry.listeners) {
        listener(wait);
    }
    return marked;
};

const stop = (): void => {
    if (clock !== undefined && followed.size === 0) {
        clearInterval(clock);
        clock = undefined;
    }
};

const arm = (): void => {
    if (clock === undefined) {
        // The fleet's one clock, armed by whichever conversation's run is followed first: outside that turn's log context,
        // or every run it finds stalled is logged as that conversation's.
        // allow(product-polling): the kernel tells nobody that a process blocked reading its terminal; /proc says it only when asked, so it is asked while any run is followed, and the clock stops with the last.
        clock = outsideLogContext(() => setInterval(() => void lookAtRuns(), LOOK_MS));
        clock.unref();
    }
};

/**
 * Follows the run whose capture is `dir` until the returned stop is called; `listener` hears each time it starts or
 * stops waiting for input. Several followers share one look: a foreground call filed as a job is followed by both
 * until the call's own follower lets go, so nothing it learned is lost in the hand-over. `owner` is the conversation
 * the run belongs to, said when it is found waiting.
 */
export const followRun = (dir: string, listener?: Listener, options: { readonly now?: number; readonly owner?: string | undefined } = {}): (() => void) => {
    let entry = followed.get(dir);
    if (entry === undefined) {
        entry = { since: options.now ?? Date.now(), listeners: new Set(), owner: undefined, leader: undefined, lookedAt: undefined, stillness: undefined, wait: undefined };
        followed.set(dir, entry);
    }
    entry.owner ??= options.owner;
    const own: Listener = listener ?? (() => undefined);
    entry.listeners.add(own);
    arm();
    const held = entry;
    return () => {
        held.listeners.delete(own);
        if (held.listeners.size === 0 && followed.get(dir) === held) {
            followed.delete(dir);
            void mark(dir, undefined);
            stop();
        }
    };
};

/** What the run in `dir` is waiting on, if it is waiting for input. */
export const inputWaitAt = (dir: string): InputWait | undefined => followed.get(dir)?.wait;

/**
 * One look at every followed run old enough to look at; never throws, since it runs off a timer. Exported so a test can
 * look on its own clock, over its own /proc.
 */
export const lookAtRuns = async (procRoot = "/proc", now: number = Date.now()): Promise<void> => {
    if (looking) {
        return;
    }
    looking = true;
    try {
        const due = [...followed].filter(([, entry]) => lookDue(entry, now));
        // A run that has finished or whose dir was swept waits on nobody; its followers let go in their own time.
        const over = await Promise.all(due.map(async ([dir]) => (await runFileThere(dir, "status")) || !(await runDirThere(dir))));
        const marks = due.filter((_, index) => over[index] === true).map(([dir, entry]) => settle(dir, entry, undefined));
        const live = due.filter((_, index) => over[index] === false);
        const unresolved = live.filter(([, entry]) => entry.leader === undefined).map(([dir]) => dir);
        if (unresolved.length > 0) {
            const leaders = await jobRunnerPids(unresolved, procRoot);
            for (const [dir, leader] of leaders) {
                const entry = followed.get(dir);
                if (entry !== undefined) {
                    entry.leader = leader;
                }
            }
        }
        const runs = new Map<string, RunToSample>();
        for (const [dir, entry] of live) {
            if (entry.leader !== undefined) {
                runs.set(dir, { leader: entry.leader, outputPath: join(dir, "out") });
            }
        }
        const samples = await sampleRuns(runs, procRoot, now);
        for (const [dir] of runs) {
            const entry = followed.get(dir);
            if (entry === undefined) {
                continue;
            }
            entry.lookedAt = now;
            const sample = samples.get(dir);
            if (sample === undefined) {
                // Its runner is gone: the status is on its way, and nothing is reading a terminal.
                entry.stillness = undefined;
                marks.push(settle(dir, entry, undefined));
                continue;
            }
            entry.stillness = stillnessAfter(entry.stillness, sample);
            marks.push(settle(dir, entry, inputWaitOf(entry.stillness)));
        }
        await Promise.all(marks);
    } catch {
        // a look that failed (a /proc that could not be listed) finds nothing; the next one tries again.
    } finally {
        looking = false;
    }
};
