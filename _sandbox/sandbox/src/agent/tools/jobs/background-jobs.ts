import { randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { queueOnFile } from "@intentic/base/fs";
import { oneLine } from "@intentic/base/one-line";
import type { AgentJob } from "@intentic/sandbox-contract/schemas/agents";
import { profileOf, type TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { z } from "zod";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import type { Holding } from "../../../conversations/actor/conversation-holdings.js";
import { holdSandboxDir, sandboxDirReleased } from "../../../conversations/worktrees/sandbox-dirs.js";
import { untilFileAppears, whenFileAppears } from "../file-appears.js";
import { tellJobEnded } from "./job-ended.js";
import { onRuntimeChange, publishRuntimeChange } from "../../../seams/runtime-feed.js";
import { endSession } from "../../../seams/session-processes.js";
import { opt } from "../../../opt.js";
import { outsideLogContext } from "../../../logger.js";
import { followRun, inputWaitAt } from "./input-wait-follow.js";
import type { TerminalHandoff } from "../../../terminal/terminal-handoff.js";
import { makeNamedRunDir, readRunFile, readRunFileNow, replaceRunFile, runDirSettled, runDirThereNow, runFileThere, runFileThereNow } from "./run-files.js";
import { endJail, jailedRunners, type JobJail } from "./jailed/jail.js";
import { forgetJailedJob, jailedJobRecords, rememberJailedJob } from "./jailed/jailed-job-records.js";
import { JobFileSchema } from "./job-file-schema.js";
import { forgetKeptJob, rememberKeptJob } from "./kept-job-records.js";
import { COMMAND_FILE, JOB_FILE, NEVER_RAN, OUTPUT_FILE, publishEnd, settleRunnerlessJobs, STATUS_BYTES, STATUS_FILE } from "./job-files.js";
import { jobRunnerPids } from "./job-processes.js";

export { settleLostRuns } from "./job-files.js";

// Every `run_in_background` Bash call, which outlives the per-turn CLI in its own pane, held by its conversation's
// actor, whose card lists it (`jobs-shown`).

// Longest a job may hold a terminal and an armed watch, in ms, whether or not it ever exits; a job left running for the
// person (`handed`) is theirs, and holds its terminal until it exits or they stop it.
export const JOB_MAX_MS = 6 * 3_600_000;

// Under the reaper's `intentic-run-` tmp sweep.
const JOB_DIR_PREFIX = "intentic-run-job-";

// Longest a command may be where it is quoted back to a person, after folding to one line.
const COMMAND_LINE_CHARS = 120;

// Bytes of output tail a reader is handed.
export const OUTPUT_TAIL_BYTES = 4_000;

// Longest wait, in ms, between a command exiting and its card saying so when the status file's own arrival went unseen.
const END_POLL_MS = 30_000;

// Ended jobs a conversation's card keeps, newest last.
export const ENDINGS_KEPT = 8;

/** The job's command as one readable line. */
export const jobCommandLine = (command: string): string => oneLine(command, COMMAND_LINE_CHARS);

/** What a person is shown the job as: the agent's own description of the call, else its command. */
export const jobLabel = (description: string | undefined, command: string): string => {
    const said = oneLine(description ?? "", COMMAND_LINE_CHARS);
    return said === "" ? jobCommandLine(command) : said;
};

// The conversation a job's completion wakes, and the turn it wakes it as.
export interface BackgroundJobSeed {
    readonly conversationId: string;
    // Snapshotted at open: the turn is gone by the time the job ends.
    readonly profile: TurnProfile;
    // The actors its conversation lives in, which hold the job and show it on the card.
    readonly conversations: Actors;
    // Where the job's dir is made: a fenced turn's own temp dir, the only one its sandbox sees; the daemon's otherwise.
    readonly tmp?: string;
    readonly historyRoot?: string;
    // The jail the turn runs in, when it runs in one: its jobs live and end by it (jailed/jail.ts).
    readonly jail?: JobJail;
    // Starts telling the live turn how a foreground call it filed as a job is going (subagents/waiting/job-news.ts);
    // absent where the runtime takes no words mid-turn, so its jobs say nothing until they end.
    readonly news?: (job: BackgroundJob) => void;
    // The terminal hand-off as this turn's tool list names it, where its `terminal` server is mounted: what a call that
    // came back at a prompt only a person can answer is told to use (terminal/terminal-handoff.ts). Absent, it is told nothing of it.
    readonly handoff?: TerminalHandoff;
}

export interface BackgroundJob {
    readonly id: string;
    readonly conversationId: string;
    // The agent's own command line, never the daemon's wrapped one.
    readonly command: string;
    readonly label: string;
    // Capture dir holding the status, the output and the job file.
    readonly dir: string;
    // tmux session holding the pane, which the reaper must spare.
    readonly session: string;
    readonly startedAt: number;
    readonly profile: TurnProfile;
}

// The CLI queues a completion notice when the command exits; only a later model request reads it.
type Notice = "none" | "queued" | "read";

// What became of a job its turn left running, decided when a turn ends (job-fates.ts) and never undone: `awaited` is
// handed to a watch whose wake reports its exit; `handed` was left running for the person; `stopped` is being ended.
// Undefined while the turn that started it is still going.
type JobFate = "awaited" | "handed" | "stopped";

// Who ended a job that did not exit by itself.
export type JobStopper = NonNullable<AgentJob["stoppedBy"]>;

export interface JobRecord {
    readonly historyRoot: string | undefined;
    readonly job: BackgroundJob;
    fate: JobFate | undefined;
    shellId: string | undefined;
    toolUseId: string | undefined;
    notice: Notice;
    // Stops watching for the status file; the card moves the moment it lands.
    unwatch: (() => void) | undefined;
    // Stops following it for an input wait (input-wait-follow.ts), which the card shows while it lasts.
    unfollow: (() => void) | undefined;
    // The watch an `awaited` job was handed to.
    watch: string | undefined;
    // Where a `handed` job listens.
    ports: readonly number[] | undefined;
    stoppedBy: JobStopper | undefined;
    // Why the agent kept it for the person (the `keep` tool), the one fact that hands a job over as its turn ends.
    // Persisted immediately: a journalled turn can resume before its ending hands the job over.
    kept: string | undefined;
    // A foreground call filed as a job when it ran past its time. The CLI never knew it as a task, so no completion
    // notice marks its end read: one that finished inside its turn was the agent's to look at, and wakes nobody after.
    overran: boolean;
    // Awaited because its turn was cut off (a spent allowance, an outage, a restart), not because the agent ended its
    // turn on it: nobody chose to wait. The next run that ends cleanly without reaching it shows nobody does
    // (job-fates.ts), and it is stopped then rather than holding a six-hour wake: on 2026-10-20 a transcript scan whose
    // turn died on a usage limit outlived the clean re-run that finished the work, and would have woken a done
    // conversation four hours later.
    cut: boolean;
    // Its end is written down (noteEnded). Kept on the record, not read off ENDINGS, which keeps only a conversation's
    // newest few: read off ENDINGS, every ended job past those few still held here was published as running again.
    // On 2026-11-06 marcin.milczarek's card listed eighteen dev servers as "Stopping…", restarted turn after turn and
    // long gone, with no button left to stop them, and each end poll re-noted a few, pushing out others in turn.
    ended: boolean;
    // It ended a while before its turn did: a terminal pass saw its end with the turn still going (backgroundJobSessions).
    endedEarly: boolean;
    // The jail it runs in, for a job of a jailed turn.
    readonly jail: JobJail | undefined;
    // A jail this daemon did not start but spared at boot for the jobs in it (jailed/jailed-jobs.ts): nothing else ends it,
    // so the last of its jobs to end does.
    readonly adopted: boolean;
    // Lets go of the jail's dir, whose files say how the job ended (conversations/worktrees/sandbox-dirs.ts).
    unhold: (() => void) | undefined;
}

// A conversation's jobs, by job id, until nothing depends on one any more. One in a jail goes with its conversation: its
// jail holds what that conversation could reach, and nothing here would know to end it afterwards.
export const JOBS: Holding<JobRecord> = {
    name: "background jobs",
    dropped: (record) => {
        record.unhold?.();
        if (record.jail !== undefined && !record.ended) {
            // a refused signal leaves the jail standing; the next boot finds no record sparing it and ends it.
            void endJail(record.jail).catch(() => undefined);
        }
        forgetJailRecord(record);
    },
};
// How its recent jobs ended, by job id, newest last, for its card only: apart from JOBS, which forgets a job the moment
// nothing depends on it. Whether a job ended is its record's to say (JobRecord.ended), never whether it is still here.
const ENDINGS: Holding<AgentJob> = { name: "job endings" };
// The one poll that notices every conversation's exits, with its ear on the terminals; the fleet's, so held by none.
const END_POLL: Holding<{ readonly timer: NodeJS.Timeout; readonly unhear: () => void }> = { name: "job end poll" };
const END_POLL_ID = "end-poll";

type Actors = Pick<ConversationActors, "holdings" | "send">;
// What a reader of the jobs needs of them, which writes nothing to a card.
export type Holders = Pick<ConversationActors, "holdings">;

export const jobStatusPath = (job: BackgroundJob): string => join(job.dir, STATUS_FILE);
export const jobOutputPath = (job: BackgroundJob): string => join(job.dir, OUTPUT_FILE);

/**
 * Whether the command has exited; never half-true, since the status file is renamed into place last. Answered in this
 * step, as jobStarted is, because what a caller does next to the job's record holds only while the answer does.
 */
export const jobFinished = (job: BackgroundJob): boolean => runFileThereNow(job.dir, STATUS_FILE);

/** Whether its command reached a terminal: either file is tmux-run's first act, the pane path writing `cmd` and the no-tmux fallback `out`. */
export const jobStarted = (job: BackgroundJob): boolean => runFileThereNow(job.dir, COMMAND_FILE) || runFileThereNow(job.dir, OUTPUT_FILE);

// Longest a stopped job's runner gets to publish its own status, once its command has been signalled.
const END_WAIT_MS = 2_000;

// The status a SIGTERMed command leaves (128 + 15), for a stopped job whose runner could not write its own.
export const STOPPED_STATUS = "143";

/* A JOB'S OWN FILES ARE WRITTEN BEHIND ITS RECORD. What a job is changes in memory, in one step, and its files follow in
   the order of the changes: each write waits for the disk's journal, which held the daemon's one thread as making a run's
   files did (run-files.ts). Whoever answers somebody on the strength of a change waits for it first (jobWritten). */
const inJobOrder = <T>(dir: string, task: () => Promise<T>): Promise<T> => queueOnFile(join(dir, JOB_FILE), task);

/** Resolves once all that was written down of the job so far, its end included, is in its files. */
export const jobWritten = (job: Pick<BackgroundJob, "dir">): Promise<void> => inJobOrder(job.dir, () => runDirSettled(job.dir));

// Whether its command never reached a terminal; a dir that is gone does not say.
const unstarted = (job: BackgroundJob): boolean => runDirThereNow(job.dir) && !jobStarted(job);

// A job whose command never ran: ended in its files as tmux-run ends one, so the watch and `wait` see it end.
const endNeverRan = (job: BackgroundJob): Promise<void> => publishEnd(job.dir, NEVER_RAN, "--- intentic: this command never reached a terminal, so it never ran\n");

// The record of a job in a jail, taken off once the job is over or nothing depends on it.
const forgetJailRecord = ({ jail, historyRoot, job }: JobRecord): void => {
    if (jail !== undefined && historyRoot !== undefined) {
        void inJobOrder(job.dir, () => forgetJailedJob(historyRoot, job.id));
    }
};

const cardOf = (record: JobRecord): AgentJob => {
    const { job } = record;
    const waiting = inputWaitAt(job.dir);
    return {
        id: job.id,
        label: job.label,
        session: job.session,
        startedAt: job.startedAt,
        ...(record.fate === "awaited" && record.watch !== undefined ? { watch: record.watch } : {}),
        ...(record.fate === "handed" ? { handed: true } : {}),
        ...(record.ports === undefined ? {} : { ports: [...record.ports] }),
        ...(record.stoppedBy === undefined ? {} : { stoppedBy: record.stoppedBy }),
        ...opt("inputWait", waiting === undefined || record.stoppedBy !== undefined ? undefined : { since: waiting.since, program: waiting.program }),
    };
};

// The status file's own mtime is the exit, however late it is noticed; its body is the exit code.
const endOf = (record: JobRecord): AgentJob => {
    const { job } = record;
    // What it was waiting on, or left running for, is over once it ends; who stopped it is what stays worth saying.
    const { watch: _watch, handed: _handed, inputWait: _inputWait, ...card } = cardOf(record);
    try {
        const status = readRunFileNow(job.dir, STATUS_FILE, STATUS_BYTES);
        const code = Number(status.text.trim());
        // Clamped to the start: a filesystem clock coarser than Date.now() can date a quick exit before it began.
        const endedAt = Math.max(job.startedAt, Math.round(status.mtimeMs));
        return { ...card, endedAt, ...(Number.isInteger(code) ? { exitCode: code } : {}) };
    } catch {
        return { ...card, endedAt: Date.now() };
    }
};

// How long a jail's dir outlives a job nothing depends on any more: two looks of the watch its end wakes, which reads its
// code and output there (background-adoption.ts CHECK_INTERVAL_S).
const JAIL_LINGER_MS = 60_000;

const takeSandboxDir = async (jail: JobJail): Promise<void> => {
    await endJail(jail);
    await sandboxDirReleased(jail.dir);
    // what cannot be taken stays as disk under the overlays, which the conversation's own end takes.
    await rm(jail.dir, { recursive: true, force: true }).catch(() => undefined);
};

// A jailed job that ended, or that nothing waits on any longer: its record goes, and a jail kept over a restart for it
// ends once no other job of it is running. A jail of this run's own ends by itself (turn-sandbox.ts ANCHOR_SCRIPT).
const leaveJail = (actors: Actors, record: JobRecord): void => {
    const { jail } = record;
    if (jail === undefined) {
        return;
    }
    forgetJailRecord(record);
    const others = actors
        .holdings(JOBS)
        .entries()
        .some(([, other]) => other !== record && !other.ended && other.jail?.dir === jail.dir);
    if (record.adopted && !others) {
        // a refused signal leaves the jail standing, with the reaper's clock on what runs in it.
        void takeSandboxDir(jail).catch(() => undefined);
    }
};

// Once per job; answers whether this call was the one that wrote it down.
const noteEnded = (actors: Actors, record: JobRecord): boolean => {
    const { job } = record;
    if (record.ended) {
        return false;
    }
    record.ended = true;
    void inJobOrder(job.dir, () => forgetKeptJob(record.historyRoot, job.id));
    leaveJail(actors, record);
    const endings = actors.holdings(ENDINGS);
    endings.hold(job.conversationId, job.id, endOf(record));
    // A server left for the person is on the ports list by its job's name (ports.routes.ts), which this takes off.
    if (record.fate === "handed" || record.ports !== undefined) {
        publishRuntimeChange("ports");
    }
    for (const stale of endings.of(job.conversationId).slice(0, -ENDINGS_KEPT)) {
        endings.drop(stale.id);
    }
    tellJobEnded();
    return true;
};

const publish = (actors: Actors, conversationId: string): void => {
    const running = actors
        .holdings(JOBS)
        .of(conversationId)
        .filter((record) => !record.ended)
        .map(cardOf);
    actors.send(conversationId, { kind: "jobs-shown", jobs: [...running, ...actors.holdings(ENDINGS).of(conversationId)] });
};

// The card moves on to its end from here: nothing about a job that exited is listened to any more.
const stopFollowing = (record: JobRecord): void => {
    record.unwatch?.();
    record.unwatch = undefined;
    record.unfollow?.();
    record.unfollow = undefined;
};

/** Writes down every job that exited since the last look, and publishes the conversations it moved. */
export const sweepJobEnds = (actors: Actors): void => {
    const jobs = actors.holdings(JOBS).entries();
    const moved = new Set<string>();
    for (const [, record] of jobs) {
        if (!record.ended && jobFinished(record.job) && noteEnded(actors, record)) {
            stopFollowing(record);
            moved.add(record.job.conversationId);
        }
    }
    for (const conversationId of moved) {
        publish(actors, conversationId);
    }
    const poll = actors.holdings(END_POLL);
    const armed = poll.get(END_POLL_ID);
    if (armed !== undefined && !jobs.some(([, record]) => !record.ended)) {
        clearInterval(armed.timer);
        armed.unhear();
        poll.drop(END_POLL_ID);
    }
};

// One timer for every running job, stopped once none is left; unref'd, since a job never holds the daemon up. It sweeps
// the fleet that armed it, outside the arming turn's log context, since it serves every conversation. Each sweep first
// writes the end of a job whose runner went with its pane, which nothing else would (job-files.ts): a job ending by itself
// is heard off its status file (followJob), and a change to the terminals (system/runtime-watch.ts) sweeps at once.
const followEnds = (actors: Actors): void => {
    const poll = actors.holdings(END_POLL);
    if (!poll.has(END_POLL_ID)) {
        const sweep = (): void => void settleRunnerlessJobs(actors.holdings(JOBS).entries().map(([, record]) => record.job)).then(() => sweepJobEnds(actors));
        // allow(product-polling): a runner killed with its pane writes no status, and the daemon is not its parent, so no exit event reaches it; /proc is read while any job runs, and stops with the last.
        const timer = outsideLogContext(() => setInterval(sweep, END_POLL_MS));
        timer.unref();
        const unhear = onRuntimeChange((domains) => {
            if (domains.includes("terminals")) {
                sweep();
            }
        });
        poll.hold(undefined, END_POLL_ID, { timer, unhear });
    }
};

const followJob = (actors: Actors, record: JobRecord): void => {
    record.unwatch = whenFileAppears(jobStatusPath(record.job), () => sweepJobEnds(actors));
    // Its card says so the moment it starts or stops waiting for input, and a parked `wait` hears it (work-wait.ts).
    record.unfollow = followRun(
        record.job.dir,
        () => {
            if (actors.holdings(JOBS).get(record.job.id) === record) {
                publish(actors, record.job.conversationId);
            }
        },
        { owner: record.job.conversationId },
    );
    followEnds(actors);
};

// Every path out of JOBS comes through here, so a job that exited is written down before it is forgotten. `ended` for one
// whose end is on its way to its files (endNeverRan).
export const forgetJob = (actors: Actors, record: JobRecord, ended = jobFinished(record.job)): void => {
    actors.holdings(JOBS).drop(record.job.id);
    stopFollowing(record);
    if (ended) {
        noteEnded(actors, record);
    } else {
        leaveJail(actors, record);
    }
    if (record.unhold !== undefined) {
        setTimeout(record.unhold, JAIL_LINGER_MS).unref();
    }
    publish(actors, record.job.conversationId);
};

// Left running for the person, or kept to be.
const forPerson = (record: JobRecord): boolean => record.fate === "handed" || record.kept !== undefined;

// The record as it stands in this step, written behind the changes before it; sibling temp plus rename, so a reader after
// a crash finds one whole version or the other.
const persist = (record: JobRecord): void => {
    const { dir, profile, ...job } = record.job;
    const file: z.infer<typeof JobFileSchema> = {
        ...job,
        turn: profile,
        ...opt("kept", record.kept),
        ...(record.shellId === undefined ? {} : { shellId: record.shellId }),
        ...(record.fate === "awaited" ? { adopted: true } : {}),
        ...(record.fate === "awaited" && record.cut ? { cut: true } : {}),
        ...(record.fate === "handed" ? { handed: true } : {}),
        ...(record.ports === undefined ? {} : { ports: [...record.ports] }),
        ...(record.watch === undefined ? {} : { watch: record.watch }),
        ...(record.overran ? { overran: true } : {}),
    };
    const { historyRoot, jail, ended } = record;
    const receipt = forPerson(record);
    void inJobOrder(dir, async () => {
        try {
            if (receipt) {
                await rememberKeptJob(historyRoot, record.job);
            }
            if (jail !== undefined && historyRoot !== undefined && !ended) {
                await rememberJailedJob(historyRoot, { ...file, dir, jail });
            }
            await replaceRunFile(dir, JOB_FILE, JSON.stringify(file), `${JOB_FILE}.tmp`);
        } catch {
            // the record lives on in memory; only a restart under the job (or a recreate, for the receipt) would miss what this write carried.
        }
    });
};

interface JobPlace {
    readonly id: string;
    readonly dir: string;
}

/** A new job's id and the capture dir it is to have, not made yet. */
export const newJobPlace = (seed: BackgroundJobSeed): JobPlace => {
    const id = randomUUID();
    return { id, dir: join(seed.tmp ?? tmpdir(), `${JOB_DIR_PREFIX}${id}`) };
};

/** A new job's dir, for openBackgroundJob to file it in; undefined when it cannot be made, which leaves the command an ordinary one. */
export const makeJobDir = async (seed: BackgroundJobSeed): Promise<JobPlace | undefined> => {
    const place = newJobPlace(seed);
    try {
        await makeNamedRunDir(place.dir);
        return place;
    } catch {
        // a dir that cannot be made leaves the command an ordinary one, as promised above; it still runs.
        return undefined;
    }
};

/**
 * Files a job in the dir made for it (makeJobDir): made before the pane, since a watch on a dir that does not exist yet
 * reads as broken. `toolUseId` pairs it with its shell id later.
 */
export const openBackgroundJob = (
    seed: BackgroundJobSeed,
    spec: { readonly command: string; readonly session: string; readonly description?: string; readonly toolUseId?: string },
    { id, dir }: JobPlace,
): BackgroundJob => fileJob(seed, { ...spec, id, dir, startedAt: Date.now() }, false);

const fileJob = (
    seed: BackgroundJobSeed,
    spec: {
        readonly id: string;
        readonly dir: string;
        readonly command: string;
        readonly session: string;
        readonly description?: string | undefined;
        readonly toolUseId?: string | undefined;
        readonly startedAt: number;
    },
    overran: boolean,
): BackgroundJob => {
    const job: BackgroundJob = {
        id: spec.id,
        conversationId: seed.conversationId,
        command: spec.command,
        label: jobLabel(spec.description, spec.command),
        dir: spec.dir,
        session: spec.session,
        startedAt: spec.startedAt,
        profile: seed.profile,
    };
    const record: JobRecord = {
        ...UNJUDGED,
        historyRoot: seed.historyRoot,
        job,
        shellId: undefined,
        toolUseId: spec.toolUseId,
        overran,
        jail: seed.jail,
        unhold: seed.jail === undefined ? undefined : holdSandboxDir(seed.jail.dir),
    };
    const actors = seed.conversations;
    actors.holdings(JOBS).hold(job.conversationId, job.id, record);
    persist(record);
    publish(actors, job.conversationId);
    followJob(actors, record);
    return job;
};

/**
 * A foreground Bash call that ran past its time (bin/tmux-run's soft timeout returned while the command runs on), filed
 * as a job in the capture dir its pane already writes its output and status into: `wait` takes its id, the card lists
 * it, and its turn's end decides its fate like any job's, instead of the agent polling a log file call after call.
 * Undefined for a dir that holds no run or one that already finished.
 */
export const fileOverrunCommand = (
    seed: BackgroundJobSeed,
    spec: {
        readonly dir: string;
        readonly command: string;
        readonly session: string;
        readonly description: string | undefined;
        readonly toolUseId: string;
        readonly startedAt: number;
    },
): BackgroundJob | undefined => {
    const probe: BackgroundJob = { id: "", conversationId: seed.conversationId, command: spec.command, label: "", dir: spec.dir, session: spec.session, startedAt: spec.startedAt, profile: seed.profile };
    if (!jobStarted(probe) || jobFinished(probe)) {
        return undefined;
    }
    return fileJob(seed, { ...spec, id: randomUUID() }, true);
};

// A record as its job starts: nothing decided about it, nothing it waits on, nobody told of its end.
const UNJUDGED = {
    historyRoot: undefined,
    fate: undefined,
    notice: "none",
    unwatch: undefined,
    unfollow: undefined,
    watch: undefined,
    ports: undefined,
    stoppedBy: undefined,
    kept: undefined,
    overran: false,
    cut: false,
    ended: false,
    endedEarly: false,
    jail: undefined,
    adopted: false,
    unhold: undefined,
} as const satisfies Omit<JobRecord, "job" | "shellId" | "toolUseId">;

// A job as its file says it was, held by nobody yet.
const recordFrom = (file: z.infer<typeof JobFileSchema>, dir: string): JobRecord => {
    const { shellId, adopted, handed, kept, ports, watch, turn, overran, cut, ...job } = file;
    return {
        ...UNJUDGED,
        job: { ...job, dir, profile: profileOf(turn) },
        fate: handed === true ? "handed" : adopted === true ? "awaited" : undefined,
        shellId,
        kept,
        toolUseId: undefined,
        watch,
        ports,
        overran: overran === true,
        cut: cut === true,
    };
};

// Undefined for anything that is not a job file; never throws, so a bad entry cannot fail a boot.
const recordOf = async (dir: string): Promise<JobRecord | undefined> => {
    try {
        const { text } = await inJobOrder(dir, () => readRunFile(dir, JOB_FILE));
        const parsed = JobFileSchema.safeParse(JSON.parse(text));
        return parsed.success ? recordFrom(parsed.data, dir) : undefined;
    } catch {
        // an entry whose file is unreadable or torn is not a job this can adopt, and a bad entry must not fail a boot.
        return undefined;
    }
};

/** Every job a daemon before this one left in a jail, off the daemon's own records of them and never the jail's files. */
export const leftJailedJobs = async (historyRoot: string): Promise<readonly JobRecord[]> =>
    (await jailedJobRecords(historyRoot)).map(({ dir, jail, ...file }) => ({ ...recordFrom(file, dir), historyRoot, jail, adopted: true }));

// Whether a job is past its time: one left running for the person is theirs to stop, so it never is (2026-10-05: kept
// servers were forgotten after six hours, and with them the session the reaper spared for them).
export const jobExpired = (record: JobRecord, now: number): boolean => record.fate !== "handed" && record.kept === undefined && now - record.job.startedAt > JOB_MAX_MS;

// Each job capture dir among a listing of `root`, with the record its own file holds; a dir with none is left out.
const jobRecordsIn = async (root: string, entries: readonly Dirent[]): Promise<readonly JobRecord[]> => {
    const dirs = entries.filter((entry) => entry.isDirectory() && entry.name.startsWith(JOB_DIR_PREFIX)).map((entry) => join(root, entry.name));
    return (await Promise.all(dirs.map(recordOf))).flatMap((record) => record ?? []);
};

// Of these records, the jobs whose status file has not landed.
const unfinishedOf = async (records: readonly JobRecord[]): Promise<readonly JobRecord[]> => {
    const ended = await Promise.all(records.map((record) => runFileThere(record.job.dir, STATUS_FILE)));
    return records.filter((_, index) => ended[index] === false);
};

/**
 * The capture dirs of jobs left running for the person and still running, read from their own files: the boot sweep
 * spares their sessions (bootstrap/boot-chain.ts) and the tmp sweep their dirs (system/boot/reaper.ts), before any
 * daemon has taken them back. Never throws.
 */
export const keptJobDirs = async (root: string = tmpdir()): Promise<readonly string[]> => {
    try {
        return (await unfinishedOf((await leftJobs(root)).filter(forPerson))).map((record) => record.job.dir);
    } catch {
        // a tmp that cannot be listed holds no job dir the sweeps could spare, and this runs at boot, where it must not throw.
        return [];
    }
};

/**
 * Unfinished recorded jobs are adopted after the boot sweep; only sessions with no live record are orphans. Kept jobs
 * first. Tmp is listed once and off the main thread: listed synchronously three times over, it held boot 0.3-0.4 s.
 */
export const restorableJobSessions = async (root: string = tmpdir(), now = Date.now()): Promise<readonly string[]> => {
    // an unlistable tmp holds no record to spare by, and boot must not throw.
    const records = await unfinishedOf(await jobRecordsIn(root, await readdir(root, { withFileTypes: true }).catch(() => [])));
    const unfinished = records.filter((record) => jobStarted(record.job) && !jobExpired(record, now));
    return [...new Set([...records.filter(forPerson), ...unfinished].map((record) => record.job.session))];
};

/** Every job's record as its capture dir holds it, read before the gate opens: what a daemon before this one left. */
export const leftJobs = async (root: string = tmpdir()): Promise<readonly JobRecord[]> => jobRecordsIn(root, await readdir(root, { withFileTypes: true }));

/** Once at boot: re-files the still-running jobs a dead daemon left, each as adopted as its own file says. */
export const restoreBackgroundJobs = (actors: Actors, left: readonly JobRecord[], now: number = Date.now()): readonly BackgroundJob[] => {
    // The old CLI cannot dispatch an unstarted call; a resumed turn issues a fresh call.
    const neverRan = new Set(left.filter((record) => unstarted(record.job)));
    for (const record of neverRan) {
        void endNeverRan(record.job);
    }
    const restored = left.filter((record) => !neverRan.has(record) && !jobFinished(record.job) && !jobExpired(record, now));
    for (const record of restored) {
        record.unhold = record.jail === undefined ? undefined : holdSandboxDir(record.jail.dir);
        actors.holdings(JOBS).hold(record.job.conversationId, record.job.id, record);
        followJob(actors, record);
    }
    for (const conversationId of new Set(restored.map((record) => record.job.conversationId))) {
        publish(actors, conversationId);
    }
    return restored.map((record) => record.job);
};

// The stream's facts about a job, in arrival order: named, its completion notice queued, that notice read.

/** From the CLI's `task_started` for the Bash call that opened the job. */
export const noteJobShell = (actors: Holders, toolUseId: string, shellId: string): void => {
    for (const [, record] of actors.holdings(JOBS).entries()) {
        if (record.toolUseId === toolUseId) {
            record.shellId = shellId;
            persist(record);
            return;
        }
    }
};

/** From the CLI's `task_notification`. */
export const noteJobNotice = (actors: Holders, shellId: string): void => {
    for (const [, record] of actors.holdings(JOBS).entries()) {
        if (record.shellId === shellId && record.notice === "none") {
            record.notice = "queued";
        }
    }
};

// When each conversation's turn last sent the model a main-thread request: the clock its prompt cache runs from.
const LAST_REQUEST: Holding<number> = { name: "last model request" };

/** A main-thread model request reads every completion notice queued before it, and warms the prompt cache again. */
export const noteModelRequest = (actors: Holders, conversationId: string, at: number = Date.now()): void => {
    actors.holdings(LAST_REQUEST).hold(conversationId, conversationId, at);
    for (const record of actors.holdings(JOBS).of(conversationId)) {
        if (record.notice === "queued") {
            record.notice = "read";
        }
    }
};

/** When the conversation's turn last sent a main-thread request, as noteModelRequest heard it; undefined before any. */
export const lastModelRequestAt = (actors: Holders, conversationId: string): number | undefined => actors.holdings(LAST_REQUEST).get(conversationId);

export interface SettledJobs {
    // Still running when the turn ended.
    readonly running: readonly BackgroundJob[];
    // Finished with a completion notice the model never read.
    readonly unseen: readonly BackgroundJob[];
}

/**
 * A settled turn's jobs, each handed out once; a job whose completion the model read retires here. Only a job its
 * turn's ending left undecided is handed out: one left running for the person, or being stopped, wakes nothing. `cut`
 * is whether that turn was cut off rather than ended (JobRecord.cut). What it decided is on its way to the jobs' files
 * (jobWritten).
 */
export const settledBackgroundJobs = (actors: Actors, conversationId: string, cut = false): SettledJobs => {
    const running: BackgroundJob[] = [];
    const unseen: BackgroundJob[] = [];
    for (const record of actors.holdings(JOBS).of(conversationId)) {
        // The turn's CLI is gone, so a call that had not reached tmux-run by now never will.
        const neverRan = unstarted(record.job);
        if (neverRan) {
            void endNeverRan(record.job);
        }
        if (neverRan || jobFinished(record.job)) {
            forgetJob(actors, record, true);
            // One that ended early with no notice of it is under a runtime that sends none, and wakes nobody: its agent
            // worked on past the end, with the command's output there to read.
            const told = record.notice === "read" || (record.endedEarly && record.notice === "none");
            if (!told && record.fate === undefined && !record.overran) {
                unseen.push(record.job);
            }
            continue;
        }
        if (record.fate !== undefined || record.kept !== undefined) {
            continue;
        }
        record.fate = "awaited";
        record.cut = cut;
        persist(record);
        running.push(record.job);
    }
    return { running, unseen };
};

/* AN ENDED JOB IS ITS AGENT'S TO ASK ABOUT UNTIL ITS TURN SETTLES (2026-12-28). The terminal pass below used to forget a
   job the moment it saw it had ended, mid-turn too, so a `wait` on a command that finished while the agent worked on
   something else answered `unknown-target`, "its ending was already reported", though nothing had reported it: 9 of 52
   waits on one runner that day, one agent writing that the result "was never seen" and running the check again. A `stop`
   on such a command went looking for a subagent of that name. The settle (settledBackgroundJobs) retires it; the ceiling
   bounds one whose turn never settles, a job kept for the person included. */
const askable = (record: JobRecord, now: number): boolean => record.fate === undefined && now - record.job.startedAt <= JOB_MAX_MS;

/** tmux sessions holding a still-running job, for the reaper to spare; prunes expired records, and finished ones no turn may still ask about. */
export const backgroundJobSessions = (actors: Actors, now: number = Date.now()): ReadonlySet<string> => {
    const live = new Set<string>();
    for (const [, record] of actors.holdings(JOBS).entries()) {
        const finished = jobFinished(record.job);
        if (jobExpired(record, now) || (finished && !askable(record, now))) {
            forgetJob(actors, record);
        } else if (finished) {
            record.endedEarly = true;
        } else {
            live.add(record.job.session);
        }
    }
    // An end nothing heard is written down here, as forgetting the job writes it.
    sweepJobEnds(actors);
    return live;
};

/**
 * Records the watch an awaited job was handed to, so a stop can disarm it before the exit it waits on fires it. False
 * when the job is no longer awaited (stopped, or gone) by the time its watch armed, which the caller then disarms.
 */
export const noteJobWatch = (actors: Actors, job: BackgroundJob, watchId: string): boolean => {
    const record = actors.holdings(JOBS).get(job.id);
    if (record?.fate !== "awaited") {
        return false;
    }
    record.watch = watchId;
    persist(record);
    publish(actors, job.conversationId);
    return true;
};

/** A job the ending of one turn still has to decide about: running, and neither handed over nor being stopped. */
export interface JudgedJob {
    readonly job: BackgroundJob;
    // The call that started it, so its own command line is never read as the agent using what it started.
    readonly toolUseId: string | undefined;
    // Whether the agent kept it for the person with the `keep` tool.
    readonly kept: boolean;
    // Awaited since a turn that was cut off (JobRecord.cut).
    readonly cut: boolean;
    // The id the CLI knows it by, which a call reaching it names.
    readonly shellId: string | undefined;
}

export type KeepOutcome = "kept" | "unknown" | "ended" | "stopped";

/**
 * Records the agent's decision to leave a running job to the person, by the id its Bash call returned or the job's own:
 * the turn's ending hands it over on this fact alone (job-fates.ts). A job that already ended, or is being stopped,
 * cannot be kept.
 */
export const keepBackgroundJob = (actors: Holders, conversationId: string, id: string, reason: string): KeepOutcome => {
    const record = actors
        .holdings(JOBS)
        .of(conversationId)
        .find((candidate) => candidate.shellId === id || candidate.job.id === id);
    if (record === undefined) {
        return "unknown";
    }
    if (jobFinished(record.job)) {
        return "ended";
    }
    if (record.fate === "stopped") {
        return "stopped";
    }
    record.kept = reason;
    persist(record);
    return "kept";
};

/**
 * The conversation's jobs a run's ending has to judge: running, and neither handed over nor being stopped. Asked once
 * per run, by the turn's close (turn-placement.ts), so nothing here has to remember which run asked.
 */
export const jobsToJudge = (actors: Holders, conversationId: string): readonly JudgedJob[] =>
    actors
        .holdings(JOBS)
        .of(conversationId)
        .filter((record) => !jobFinished(record.job) && (record.fate === undefined || record.fate === "awaited"))
        .map((record) => ({ job: record.job, toolUseId: record.toolUseId, kept: record.kept !== undefined, cut: record.fate === "awaited" && record.cut, shellId: record.shellId }));

/** A job a cut-off turn left awaited that a later run reached: the wait is that run's own now, like any it ended on. */
export const awaitedByRun = (actors: Holders, job: BackgroundJob): void => {
    const record = actors.holdings(JOBS).get(job.id);
    if (record?.fate === "awaited" && record.cut) {
        record.cut = false;
        persist(record);
    }
};

/**
 * Leaves a running job to the person: it outlives the turn, wakes nothing and holds no land. Answers the watch it was
 * handed to, if an earlier ending handed it to one, for the caller to disarm.
 */
export const handJobOver = (actors: Actors, job: BackgroundJob, ports: readonly number[]): string | undefined => {
    const record = actors.holdings(JOBS).get(job.id);
    if (record === undefined || jobFinished(job)) {
        return undefined;
    }
    const watch = record.watch;
    record.fate = "handed";
    record.ports = ports;
    record.watch = undefined;
    // Nobody is owed a report of its exit now: the person holds it, and stopping it is theirs.
    record.notice = "read";
    persist(record);
    publish(actors, job.conversationId);
    // Preview offers it by its job's name from here on.
    publishRuntimeChange("ports");
    return watch;
};

/**
 * Ends a job, whoever asks: its watch is disarmed first through `disarm` (the watch engine is not importable from
 * here, and it must not reject), so its exit wakes nothing, and the card says who stopped it the moment the stop is asked. Resolves once the
 * job has ended, or once nothing is left that could end it; answers false for a job that had already ended.
 */
export const stopBackgroundJob = async (
    actors: Actors,
    job: BackgroundJob,
    by: JobStopper,
    disarm?: (conversationId: string, watchId: string) => Promise<unknown>,
): Promise<boolean> => {
    const record = actors.holdings(JOBS).get(job.id);
    if (record === undefined || jobFinished(job)) {
        return false;
    }
    const watch = record.watch;
    record.fate = "stopped";
    record.stoppedBy = by;
    record.watch = undefined;
    record.notice = "read";
    publish(actors, job.conversationId);
    if (watch !== undefined && disarm !== undefined) {
        await disarm(job.conversationId, watch);
    }
    // What was said of the job up to here, the reason it is stopped for included, is there to read before it ends.
    await jobWritten(job);
    const leader = (record.jail === undefined ? await jobRunnerPids([job.dir]) : await jailedRunners([{ dir: job.dir, jail: record.jail }])).get(job.dir);
    if (leader !== undefined && (await endSession(leader))) {
        await untilFileAppears(jobStatusPath(job), END_WAIT_MS);
    }
    // No pane left to run it (a tmux-less run, a pane already closed): its end is written down on its runner's behalf,
    // with the code a SIGTERM leaves.
    await publishEnd(job.dir, STOPPED_STATUS);
    sweepJobEnds(actors);
    return true;
};

/**
 * The conversations that wait on a job of theirs still running, each once: what a restart would cut with no turn to show for
 * it (bootstrap/working-now.ts). Not one kept or handed over, which nobody waits on, nor one past its time.
 */
export const awaitingJobs = (actors: Holders, now: number = Date.now()): readonly string[] => [
    ...new Set(
        actors
            .holdings(JOBS)
            .entries()
            .filter(([, record]) => record.fate === "awaited" && record.kept === undefined && !record.ended && !jobExpired(record, now) && !jobFinished(record.job))
            .map(([, record]) => record.job.conversationId),
    ),
];

/** The conversation's jobs still running, for `wait` on "any". */
export const runningJobsOf = (actors: Holders, conversationId: string): readonly BackgroundJob[] =>
    actors
        .holdings(JOBS)
        .of(conversationId)
        .filter((record) => !jobFinished(record.job))
        .map((record) => record.job);

/** One of the conversation's jobs, by its shell id or its own id. */
export const backgroundJobOf = (actors: Holders, conversationId: string, id: string): BackgroundJob | undefined =>
    actors
        .holdings(JOBS)
        .of(conversationId)
        .find((record) => record.shellId === id || record.job.id === id)?.job;

/** Whether the run in `dir` is one of the conversation's jobs, whose end is its turn's ending to decide (job-fates.ts). */
export const isJobRun = (actors: Holders, conversationId: string, dir: string): boolean =>
    actors
        .holdings(JOBS)
        .of(conversationId)
        .some((record) => record.job.dir === dir);

/** The id the model was given for the job, else the daemon's own. */
export const jobHandle = (actors: Holders, job: BackgroundJob): string => actors.holdings(JOBS).get(job.id)?.shellId ?? job.id;

/** The job's input wait, if it is sitting at a prompt nobody will answer (input-wait.ts). */
export const jobInputWait = (job: BackgroundJob) => (jobFinished(job) ? undefined : inputWaitAt(job.dir));
