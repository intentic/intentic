import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sleep } from "@intentic/base/async";
import { pathExists } from "@intentic/base/fs";
import { endWholeSession } from "../../../seams/session-processes.js";
import { jobRunnerPids } from "./job-processes.js";
import { inRunDir, runFileThere } from "./run-files.js";

// The files bin/tmux-run and the daemon keep in an agent run's capture dir, and the boot pass over the ones a restart cut.

// Published by atomic rename by bin/tmux-run once the command has exited; its existence is completion.
export const STATUS_FILE = "status";
// The most of a status file that is ever read: an exit code, or one of the daemon's own words for an end.
export const STATUS_BYTES = 64;
// The pane's combined output, tee'd as it runs.
export const OUTPUT_FILE = "out";
// Written by bin/tmux-run before it touches tmux; its absence once the turn is gone means the command never ran.
export const COMMAND_FILE = "cmd";
// Written by bin/tmux-run as it returns a foreground call early, its command running on: how much output it showed.
const SHOWN_FILE = "shown";
// The status body of a job whose command never ran, which no exit code can be.
export const NEVER_RAN = "never-ran";
// The status body of a run a restart took down mid-command, which left no exit code to read.
export const LOST = "lost";
// The job itself, rewritten whole as it is named and adopted, so a restarted daemon can take it back.
export const JOB_FILE = "job.json";
// Why its command ended, when it was killed for memory: the kill's one sentence (system/resources/memory-kill-words.ts,
// written by memory-kills.ts), which its report, the watch its end wakes and `wait` all say in place of a bare exit 137.
export const MEMORY_KILL_FILE = "memory-kill";
// Why it was stopped, when something other than the agent or the person stopped it (a runtime's own time limit): one
// sentence (job-stop-reasons.ts), said beside the bare 143 wherever the memory kill's would be.
export const STOP_REASON_FILE = "stop-reason";

// Every agent run's capture dir, a job's (`intentic-run-job-`) or a foreground call's filed as one when it ran past its
// time (`intentic-run-`), under the tmp sweep's prefix.
const RUN_DIR_PREFIX = "intentic-run-";

const having = async (dirs: readonly string[], test: (dir: string) => Promise<boolean>): Promise<readonly string[]> => {
    const answers = await Promise.all(dirs.map(test));
    return dirs.filter((_, index) => answers[index] === true);
};

/**
 * Publishes the end of a run no runner will: its output first, `output` in place of what it printed, then the status by
 * the atomic rename that is the end. Nothing where an end already stands. Never throws.
 */
export const publishEnd = async (dir: string, status: string, output?: string): Promise<void> => {
    try {
        await inRunDir(dir, async (run) => {
            if (await run.there(STATUS_FILE)) {
                return;
            }
            if (output !== undefined) {
                await run.write(OUTPUT_FILE, output);
            }
            await run.replace(STATUS_FILE, `${status}\n`);
        });
    } catch {
        // a dir that cannot be written is one the tmp sweep already took, with nobody left to read the end.
    }
};

/**
 * Once at boot, before the watches come back: every run filed as a job that has no status and no runner left was taken
 * down by the restart, so nothing will ever publish its end. Its end is written down for it (status `lost`, never run
 * when it never started), and the watch its conversation was handed reports that at its first look, instead of waiting
 * out its six hours on a file no runner is left to write. On 2026-10-04 a container restart did that to a watch on an
 * `npm exec` that had died with the container: re-armed for two and a half more hours, to wake a conversation whose
 * work had already landed. A runner still alive (the daemon restarted, the panes did not) is left to run.
 */
export const settleLostRuns = async (root: string = tmpdir(), procRoot = "/proc"): Promise<readonly string[]> => {
    const runs = (await readdir(root, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && entry.name.startsWith(RUN_DIR_PREFIX))
        .map((entry) => join(root, entry.name));
    return settleLost(await having(runs, (dir) => runFileThere(dir, JOB_FILE)), procRoot);
};

/**
 * The same for the job dirs named, for the jobs of jailed turns (2026-12-29): their dirs are in their jails' temp dirs on
 * the history volume and not in the daemon's own, so a restart that took one down wrote nothing for it, and its watch
 * waited out its six hours. They are named by the daemon's own records and never looked for in a jail, whose dirs are the
 * agent's to fill; an end is all that is written there, through no link (run-files.ts).
 */
export const settleLost = async (dirs: readonly string[], procRoot = "/proc"): Promise<readonly string[]> => {
    const unfinished = await having(dirs, (dir) =>
        inRunDir(dir, async (run) => !(await run.there(STATUS_FILE))).catch(
            // a dir no longer there, or reached only through a link, has no end to write.
            () => false,
        ),
    );
    return unfinished.length === 0
        ? []
        : endRunnerless(unfinished, await jobRunnerPids(unfinished, procRoot), "\n--- intentic: the sandbox restarted while this ran, and the command did not survive the restart\n");
};

/* RUNS THE DAEMON CARRIES ITSELF (2026-11-17, the shinobi-society audit). A job the daemon runs in its own process (a
   ChatGPT image made in the owner's browser, daemon-jobs.ts) has no runner for /proc to find, and its end is written by
   this process: while it is held here it is alive, and the runnerless sweep leaves it be. Held in memory only, so a
   restart, which takes the work with it, finds it unheld at boot and writes it down as lost like any other run. */
const DAEMON_HELD = new Set<string>();

/** Marks a run in `dir` as carried by this daemon process; answers the release, called once its end is written. */
export const holdDaemonRun = (dir: string): (() => void) => {
    DAEMON_HELD.add(dir);
    return () => void DAEMON_HELD.delete(dir);
};

// Writes the end of every run in `dirs` with no runner in `alive`, which none is left to publish; answers those dirs.
const endRunnerless = (dirs: readonly string[], alive: ReadonlyMap<string, number>, why: string): Promise<readonly string[]> =>
    having(
        dirs.filter((dir) => !alive.has(dir) && !DAEMON_HELD.has(dir)),
        async (dir) => {
            try {
                return await inRunDir(dir, async (run) => {
                    if (await run.there(STATUS_FILE)) {
                        return false;
                    }
                    const started = (await run.there(COMMAND_FILE)) || (await run.there(OUTPUT_FILE));
                    await run.append(OUTPUT_FILE, started ? why : "--- intentic: this command never reached a terminal, so it never ran\n");
                    await run.replace(STATUS_FILE, `${started ? LOST : NEVER_RAN}\n`);
                    return true;
                });
            } catch {
                // a dir that cannot be written is one the tmp sweep is already taking; its watch reads that as broken.
                return true;
            }
        },
    );

// How long a job is given for its pane's runner to appear before a look that finds none reads it as gone.
const RUNNER_GRACE_MS = 60_000;

// The runner each unfinished job was last seen under, so a look costs a read per job rather than one per process: the
// terminals move every second or two while agents work, and each move looked through all of /proc (2026-12-26).
let runners: ReadonlyMap<string, number> = new Map();

/* A RUNNER GONE WHILE THE DAEMON RAN (2026-11-05). A job's end is its status file, which its runner publishes; a runner
   killed with its pane (a hangup, a kill of its whole process group, a tmux server gone) publishes none, and only boot
   looked for runs left that way. marcin.milczarek's four servers, kept for him, read "running" for four hours with
   nothing listening on any port; a job killed that way here read "running" with no process left. The end poll asks this
   too: every unfinished job past its grace whose runner is gone has its end written, as boot writes it. Never throws. */
export const settleRunnerlessJobs = async (jobs: readonly { readonly dir: string; readonly startedAt: number }[], now = Date.now(), procRoot = "/proc"): Promise<readonly string[]> => {
    try {
        const due = await having(
            jobs.filter((job) => now - job.startedAt >= RUNNER_GRACE_MS).map((job) => job.dir),
            async (dir) => !(await runFileThere(dir, STATUS_FILE)),
        );
        runners = await jobRunnerPids(due, procRoot, runners);
        return await endRunnerless(due, runners, "\n--- intentic: this command's terminal went away without it publishing an exit, so it is no longer running\n");
    } catch {
        // /proc or a run's dir unreadable for one look leaves every job as it was; the next poll looks again.
        return [];
    }
};

// How long a pane its wrapper had just asked tmux for may take to show a runner, once the wrapper is gone.
const PANE_OPENING_MS = 500;

/* A TURN'S OPEN COMMANDS END WITH IT, WHATEVER BECAME OF THEIR WRAPPERS (2026-12-29). Codex and Pi stop a command by
   SIGKILL to its process group, which takes bin/tmux-run before the trap that closes the pane, so a stopped turn's
   command ran on until the reaper's ten minutes were up. The daemon ends the pane's whole session itself, the runner with
   it, so a runner about to start its command starts none. */
/**
 * Ends every command in `dirs` (a turn's runs, less those filed as jobs) still in its pane, by the runner that names its
 * dir. One bin/tmux-run already returned early is left to run on unless the turn was `stopped`. Never throws.
 */
export const endOpenRuns = async (dirs: readonly string[], stopped: boolean): Promise<void> => {
    const isOpen = async (dir: string): Promise<boolean> => {
        const [started, finished, shown] = await Promise.all([COMMAND_FILE, STATUS_FILE, SHOWN_FILE].map((name) => pathExists(join(dir, name))));
        return started === true && finished !== true && (stopped || shown !== true);
    };
    const openOf = (runs: readonly string[]): Promise<readonly string[]> => having(runs, isOpen);
    const endThose = async (runs: readonly string[]): Promise<readonly string[]> => {
        const leaders = await jobRunnerPids(runs);
        await Promise.all([...leaders.values()].map((leader) => endWholeSession(leader)));
        return openOf(runs.filter((dir) => !leaders.has(dir)));
    };
    try {
        const unseen = await endThose(await openOf(dirs));
        if (unseen.length > 0) {
            await sleep(PANE_OPENING_MS, { unref: true });
            await endThose(unseen);
        }
    } catch {
        // a /proc that cannot be read, or a process that may not be signalled, leaves the pane to the reaper's clock.
    }
};
