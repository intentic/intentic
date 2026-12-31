import type { Logger } from "pino";
import type { ConversationActors } from "../../../../conversations/actor/conversation-actors.js";
import { runningPhase } from "../../../../conversations/actor/conversation-state.js";
import type { SparedJail } from "../../../../system/boot/generation-sweep.js";
import type { JailedJobShields } from "../../../../system/boot/reaper.js";
import type { ScannedProcess } from "../../../../system/resources/process-scan.js";
import {
    forgetJob,
    type Holders,
    jobExpired,
    jobFinished,
    type JobRecord,
    JOBS,
    jobStarted,
    jobWritten,
    leftJailedJobs,
    STOPPED_STATUS,
    sweepJobEnds,
} from "../background-jobs.js";
import { publishEnd } from "../job-files.js";
import { markJobStopped } from "../job-stop-reasons.js";
import { endJail, jailedRunners, jailNamespace, jailTmuxOf, type JobJail, membersOf } from "./jail.js";
import { type JailAccessDeps, jailAccessOf, stillCovers } from "./jail-access.js";

/* A BACKGROUND JOB IN A JAIL LIVES AS LONG AS ONE OUTSIDE IT, AND NO LONGER THAN ITS CONVERSATION'S ACCESS (2026-12-29).
   Outside, the shared tmux server is what says a job still runs: the reaper lists its panes, the boot sweep spares its
   sessions. A jail has a tmux server of its own, which neither sees, so its jobs were ended as leftovers two minutes after
   their turn, and at every restart. Here the daemon says which processes are a job's, from its own records and the
   kernel's pid namespaces, never from what the jail says of itself. In return a jail is ended the moment its conversation
   is over or may reach less than when it was made: it still holds the mounts and credentials of that moment. */

type Actors = Pick<ConversationActors, "holdings" | "send">;
type Jailed = JobRecord & { readonly jail: JobJail };

const inJail = (record: JobRecord): record is Jailed => record.jail !== undefined;

const jailedOf = (actors: Holders): readonly Jailed[] => actors.holdings(JOBS).entries().flatMap(([, record]) => (inJail(record) ? [record] : []));

// The jailed jobs still running that this daemon holds.
const running = (actors: Holders): readonly Jailed[] => jailedOf(actors).filter((record) => !record.ended && !jobFinished(record.job));

// The runner each was last seen under, so a pass costs a read per job rather than one per process.
let known: ReadonlyMap<string, number> = new Map();

/** The processes of every jailed job still running that nobody is ending; one past its time shields nothing. */
export const jailedJobProcesses = async (actors: Holders, now: number = Date.now()): Promise<JailedJobShields> => {
    const jobs = running(actors).filter((record) => record.fate !== "stopped" && !jobExpired(record, now));
    known = await jailedRunners(jobs.map(({ job, jail }) => ({ dir: job.dir, jail })), known);
    const panes = new Map<number, string>();
    const servers = new Set<number>();
    for (const { job, jail } of jobs) {
        const runner = known.get(job.dir);
        if (runner === undefined) {
            continue;
        }
        // Named apart from the shared server's sessions, which may hold one of the same name.
        panes.set(runner, `jail:${job.session}`);
        const server = await jailTmuxOf(runner, jail);
        if (server !== undefined) {
            servers.add(server);
        }
    }
    return { panes, servers };
};

// Ends whole jails with every job in them, each job's end written down for it. `why` is said by its report and the wake
// its watch fires; undefined for a conversation that is over, which nobody is left to tell.
const endJails = async (actors: Actors, jobs: readonly Jailed[], why: string | undefined): Promise<void> => {
    if (why !== undefined) {
        await Promise.all(jobs.map(({ job }) => markJobStopped(job.dir, why)));
    }
    for (const jail of new Map(jobs.map((record) => [record.jail.dir, record.jail])).values()) {
        await endJail(jail);
    }
    for (const record of jobs) {
        await publishEnd(record.job.dir, STOPPED_STATUS);
        // Nobody holds it any more once its conversation was disposed of meanwhile (JOBS.dropped).
        if (why === undefined && actors.holdings(JOBS).get(record.job.id) === record) {
            forgetJob(actors, record);
        }
    }
    sweepJobEnds(actors);
    // Their records are gone before a restart could take them for jobs still to look after.
    await Promise.all(jobs.map(({ job }) => jobWritten(job)));
};

/**
 * Ends every jail a conversation's jobs are in, whichever daemon run started it: the conversation was archived or
 * discarded. One whose job just ended is ended too, since what else runs in it keeps it standing.
 */
export const endConversationJails = (actors: Actors, conversationId: string): Promise<void> =>
    endJails(
        actors,
        jailedOf(actors).filter((record) => record.job.conversationId === conversationId),
        undefined,
    );

export interface JailReviewDeps extends JailAccessDeps {
    readonly conversations: Actors & Pick<ConversationActors, "state" | "turnInFlight">;
    readonly logger: Pick<Logger, "info" | "warn">;
}

const NARROWED = "stopped by the sandbox: what this conversation may reach was narrowed since the command started, and the environment it ran in still held what was taken back. Run it again if it is still needed.";

// Whether the turn this jail was made for is still in it: a change of access applies to a conversation from its next turn,
// so the jail waits for this one to settle. Only a job the running turn started says so: an earlier turn's was in another
// jail, and one kept over a restart has no turn in it, whatever runs beside it since.
const turnInside = ({ conversations }: JailReviewDeps, { adopted, job }: Jailed): boolean => {
    const state = conversations.state(job.conversationId);
    const began = state === undefined ? undefined : runningPhase(state)?.startedAt;
    return !adopted && conversations.turnInFlight(job.conversationId) && (began === undefined || job.startedAt >= began);
};

/**
 * Ends every jail whose conversation may reach less now than when the jail was made, and says so by its jobs' ends. Asked
 * when a person's access is revoked, as a turn settles and at every pass of the reaper, which hears of no other narrowing
 * (a service's steward, a role's profile, the organisation's ceiling). Never rejects.
 */
export const reviewJailedJobs = async (deps: JailReviewDeps): Promise<void> => {
    const byConversation = Map.groupBy(running(deps.conversations), (record) => record.job.conversationId);
    for (const [conversationId, records] of byConversation) {
        try {
            const access = await jailAccessOf(deps, conversationId);
            const inside = new Set(records.filter((record) => turnInside(deps, record)).map((record) => record.jail.dir));
            const narrowed = records.filter((record) => !inside.has(record.jail.dir) && !stillCovers(access, record.jail.access));
            if (narrowed.length > 0) {
                deps.logger.info({ conversationId, jobs: narrowed.map((record) => record.job.id) }, "background jobs: ended with their jail, their conversation may reach less than when it was made");
                await endJails(deps.conversations, narrowed, NARROWED);
            }
        } catch (error) {
            deps.logger.warn({ err: error, conversationId }, "background jobs: a jail whose conversation may reach less could not be ended, the next look tries again");
        }
    }
};

// WHAT A RESTART LEAVES. A record is the daemon's own (jailed-job-records.ts), and still says nothing of what runs now:
// only a runner found in the jail it names, by the kernel's pid namespace, is a job still running.

/** The recorded jobs whose command still runs in the jail they were started in, and its runner. */
export const jailedJobsStillRunning = async (left: readonly JobRecord[], now: number = Date.now()): Promise<readonly (Jailed & { readonly runner: number })[]> => {
    const due = left.filter((record): record is Jailed => inJail(record) && jobStarted(record.job) && !jobFinished(record.job) && !jobExpired(record, now));
    const runners = await jailedRunners(due.map(({ job, jail }) => ({ dir: job.dir, jail })));
    return due.flatMap((record) => {
        const runner = runners.get(record.job.dir);
        return runner === undefined ? [] : [{ ...record, runner }];
    });
};

/**
 * The jails an earlier run left that still hold an unfinished job, with what in each is the job's: its runner, the tmux
 * server it is on and the processes that hold the jail open. The rest of a jail, the cut turn's own runtime with it, goes.
 */
export const sparedJails = async (historyRoot: string, scanned: readonly Pick<ScannedProcess, "pid" | "pgrp">[], now: number = Date.now()): Promise<readonly SparedJail[]> => {
    const jobs = await jailedJobsStillRunning(await leftJailedJobs(historyRoot), now);
    const spared: SparedJail[] = [];
    for (const inOne of Map.groupBy(jobs, (record) => record.jail.dir).values()) {
        const jail = inOne[0]?.jail;
        const namespace = jail === undefined ? undefined : await jailNamespace(jail);
        const group = scanned.find((entry) => entry.pid === jail?.pid)?.pgrp;
        if (jail === undefined || namespace === undefined || group === undefined) {
            continue;
        }
        const servers = await Promise.all(inOne.map(({ runner }) => jailTmuxOf(runner, jail)));
        spared.push({
            members: await membersOf(namespace, scanned.map((entry) => entry.pid)),
            keep: new Set([...scanned.filter((entry) => entry.pgrp === group).map((entry) => entry.pid), ...servers.flatMap((server) => server ?? [])]),
            runners: new Set(inOne.map(({ runner }) => runner)),
        });
    }
    return spared;
};
