import { keyedLock } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { Disposable, ProblemAttempt, RunSettled } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { ciFixBase, isCiFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import {
    type CiFailedStep,
    type CiFailure,
    type CiFeedEvent,
    type CiMainFailure,
    isPipelineInFlight,
    type MainFailureDecision,
    type PipelineRun,
} from "@intentic/sandbox-contract/schemas/ci";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { fixStance } from "@intentic/sandbox-contract/state/fix-stance";
import { z } from "zod";
import { type CiFixRequest, knownConversationIds, PIPELINE_REPAIR, startCiFix } from "./ci-fix.js";
import type { AgentRun } from "./daemon.js";
import { digestOf, type JobExcerpt } from "./failure-digest.js";
import { keepJobLog } from "./job-logs.js";
import { setDown, timedApart } from "./main-ends.js";
import { isFleetJob, judgedFleet, releaseAmbiguous, rerunFleet, resetMainFleet } from "./main-fleet.js";
import {
    excerptOfJob,
    type FailedJob,
    findingOf,
    fixerOf,
    fixersOf,
    heardOf,
    isMainsOwn,
    mainFailureOf,
    runningOf,
    toldAllAt,
    waitsForOwner,
    withFixPressed,
    withHeard,
    withJob,
    withLearnedSpans,
    withoutStale,
    withoutWorkflow,
    withRecovered,
    withTold,
    workflowOf,
} from "./main-streak.js";
import { opt } from "./opt.js";
import { codeFailed, resumeRunnerWaits, runnerWaitsHeard } from "./runner-waits.js";
import { bookings } from "./later.js";
import { pushedShaOf } from "./owner-steps/owner-steps.js";
import {
    ASK_MAIN,
    failingNow,
    findingsDigest,
    followUp,
    type HandOverReason,
    openingPreface,
    owns,
    type Parked,
    reachableWords,
    type Replaced,
    replacedWords,
    resumeWords,
} from "./main-words.js";
import { type CiProject, isMainLine, orElse, projectOf, type Repair, tell } from "./repair.js";

/* One persisted fix conversation per default-branch failure streak; hand a run's failed jobs over HANDOVER_DELAY_MS after the first
 * of them, or when the run finishes, whichever is sooner, and any that fail later in it as they come.
 * Send later failures to the same conversation; end the streak after every affected workflow has a later passing run.
 * The agent owns the failure until then (2026-12-04): no turn budget, and only a person's stop hands it back. A turn that
 * changed nothing waits for the next news; one that failed or was cut off is set going again after a doubling wait
 * (RETRY_FIRST_MS..RETRY_MAX_MS); an agent gone, archived or refusing words is replaced by a fresh attempt. With
 * `pushFixes` on it pushes its own fixes to the branch (ci-fix.ts pushNote). Exclude fleet failures and re-run an all-fleet-failure
 * run's failed jobs once, starting nobody, and a job that only might be the fleet's first too (main-fleet.ts).
 * Persist in this extension's record (repair-store.ts) across restarts. Every turn of the agent runs as the `pipeline-repair`
 * job, and (2026-12-21) that job being on a rung of the model ladder is the owner's one switch (`repairOnLadder`): on no
 * rung, report failures without starting repairs. Until then the extension's own `autoRepair` setting was the switch,
 * whatever rung the job was on. (2026-11-26) The daemon's ci/main-fixer.ts until it moved into the pipelines extension: it hears CI on its event
 * stream (`api.events.onCi`: a run that finished, a job that failed with what the forge said of it), reads the forge through
 * the core's routes, starts its fix agent as any problem gets one (`api.problems`, ci-fix.ts) and tells it more through
 * POST /agent. */

// The wait before a fix agent whose turn failed or was cut off is set going again, doubling with each such turn in a row
// up to the cap. Until 2026-12-04 such a turn handed the failure to the owner, as did a third turn: on a main that failed
// 129 runs in 14 days it was handed back about twenty times, each time sitting until somebody pressed Continue.
export const RETRY_FIRST_MS = 2 * 60_000;
const RETRY_MAX_MS = 60 * 60_000;
// How long a failed job waits before it is handed over, so the jobs one cause fails at the same moment go as one message
// (preflight and quick on one finding, the jobs one broken install fails). It used to wait for the whole run, up to 45
// minutes: across 35 red stretches of main (2026-10-23..11-05) that held the agent back a median 14 minutes after the
// first failure, while the jobs that fail later in a run land minutes apart and are sent into its live turn for free.
const HANDOVER_DELAY_MS = 90_000;

// What became of one failed job: somebody's (sent, recorded, or not main's), or the fleet's.
type Verdict = "code" | "fleet" | "skipped";

// A run's failed jobs heard and not yet handed over, by job id, the clock that hands them over if the run goes on, and the
// work held meanwhile, so an update waits for the handover rather than lose it (`api.work.hold`).
interface Batch {
    readonly jobs: Map<number, Parked>;
    readonly timer: ReturnType<typeof setTimeout>;
    readonly held: Disposable;
}

// What only this process holds: a lock per branch, so one branch's news is decided in the order it arrived, and each
// run's failed jobs not yet handed over (the fleet's are main-fleet.ts's).
// Losing them to a restart costs a read: `heard` is written only at a handover, so the activation's replay of the runs since
// the streak began (resumeMainFixer) parks and hands over again whatever this process held.
let serially = keyedLock<string>();
const batches = new Map<string, Batch>();
let handoverDelayMs = HANDOVER_DELAY_MS;
// Each branch's fix agent to set going again (retryFixer); the time it is due is on file (`retryAt`), so a restart books
// it again (resumeMainFixer).
const retries = bookings();
let retryFirstMs = RETRY_FIRST_MS;

const keyOf = (repo: string, branch: string): string => `${repo}\n${branch}`;
const batchKeyOf = (repo: string, runId: number): string => `${repo}\n${runId}`;

const decided = async (repair: Repair, repo: string, branch: string, decision: MainFailureDecision): Promise<void> => {
    await repair.store.failure(repo, branch, (current) => (current === undefined ? current : { ...current, decisions: [...current.decisions, decision] }));
};

// A batch's clock and hold, let go of.
const release = (batch: Batch): void => {
    clearTimeout(batch.timer);
    batch.held.dispose();
};

// What the record says of a failure nobody was sent to: the owner's switch, named where it is.
const NOT_ASSIGNED = "The Main CI repair job is on no rung of the model ladder (Sandbox ▸ Agent ▸ Jobs), so nobody was sent.";

// The one hand-back left, in the few words the sandbox says it in. The decision carries the reason too, for a screen to
// word in its own language.
const STOPPED = "its fix agent was stopped";

// A person stopped the fix agent: the failure is theirs, and nothing more is sent to it until somebody presses Fix.
const handOver = async (repair: Repair, repo: string, branch: string, fixer: string | undefined): Promise<void> => {
    retries.drop(keyOf(repo, branch));
    await repair.store.failure(repo, branch, (current) => (current === undefined ? current : withoutRetry(current)));
    await decided(repair, repo, branch, {
        kind: "spent",
        reason: "stopped",
        ...opt("conversationId", fixer),
        at: Date.now(),
        detail: `${STOPPED.charAt(0).toUpperCase()}${STOPPED.slice(1)}.`,
    });
    repair.logger.info({ repo, branch, fixer, reason: "stopped" }, "ci repair: the failure was handed to the owner");
    tell(repair, "ci.repair_needs_you", `${branch} of ${repo} still fails and waits for you: ${STOPPED}.`, "error", fixer);
};

// How a fix agent's turn ended, as the fixer acts on it: still going (working, parked on a person, waiting on its
// allowance), clean (with a change held or landed, or with none, as a pushed fix leaves it), stopped by a person, or
// broken off (failed, cut off, turned away), which is set going again after a wait.
type Ending = "going" | "changed" | "clean" | "stopped" | "broken";
const endingOf = (agent: AgentSummary): Ending => {
    const stance = fixStance(agent).kind;
    if (stance === "ready" || stance === "landed") {
        return "changed";
    }
    if (stance !== "ended") {
        return "going";
    }
    return agent.status === "idle" ? "clean" : agent.status === "stopped" ? "stopped" : "broken";
};

// The streak with no retry waiting.
const withoutRetry = (streak: CiFailure): CiFailure => {
    const { retryAt: _due, ...rest } = streak;
    return rest;
};

// A fix agent read off the daemon: `{ agent: undefined }` when no such conversation exists, undefined when the daemon
// could not be asked, which must not read as gone (a second agent would be started beside the first).
const readAgent = async (repair: Repair, fixer: string): Promise<{ readonly agent: AgentSummary | undefined } | undefined> => {
    try {
        return { agent: await repair.daemon.agent(fixer) };
    } catch (error) {
        repair.logger.warn({ fixer, err: errorMessage(error) }, "ci repair: the fix agent could not be read");
        return undefined;
    }
};

const armRetry = (repair: Repair, repo: string, branch: string, at: number): void =>
    retries.book(repair, keyOf(repo, branch), at, {
        label: "a CI fix to set going again",
        run: () => retryFixer(repair, repo, branch),
        failed: "ci repair: the fix agent could not be set going again",
        where: { repo, branch },
    });

// One more turn broken off in a row: the retry is booked after a wait that doubles with each, up to the cap.
const bookRetry = async (repair: Repair, repo: string, branch: string, why: string): Promise<void> => {
    const next = await repair.store.failure(repo, branch, (current) =>
        current === undefined
            ? current
            : { ...current, retries: (current.retries ?? 0) + 1, retryAt: Date.now() + Math.min(RETRY_MAX_MS, retryFirstMs * 2 ** (current.retries ?? 0)) },
    );
    if (next?.retryAt !== undefined) {
        armRetry(repair, repo, branch, next.retryAt);
        repair.logger.info({ repo, branch, why, retries: next.retries, retryAt: next.retryAt }, "ci repair: the fix agent is set going again later");
    }
};

// An attempt to start, whatever brought it: the run its evidence is from, the evidence, the words ahead of it, and what
// the record and the activity feed say of it.
interface Opening {
    readonly runId: number;
    readonly jobs: readonly string[];
    readonly jobIds: readonly number[];
    readonly logs: string;
    readonly preface: string;
    readonly detail: string;
    readonly told: string;
    readonly resume?: FixResume | undefined;
}

const NOT_STARTED = "ci repair: the fix agent did not start";

// Puts a fix agent on the streak: the next attempt named for the run the streak began in, or the newest one carried on.
// An attempt already in play is the fix agent, and `onBusy` says what then. Whether the opening reached an agent.
const startAttempt = async (
    repair: Repair,
    project: CiProject,
    streak: CiFailure,
    branch: string,
    opening: Opening,
    onBusy: () => Promise<boolean>,
): Promise<boolean> => {
    const pushTo = (await repair.pushFixes()) ? branch : undefined;
    const at = { repo: project.repo, runId: opening.runId };
    const evidence = { failedJobs: opening.jobs, failedJobIds: opening.jobIds, logs: opening.logs, infra: false, infraReasons: [] };
    const begin = async (): Promise<ProblemAttempt> => {
        const base = ciFixBase(project.repo, streak.firstRunId, await knownConversationIds(repair));
        const fix: CiFixRequest = { project, runId: opening.runId, base, evidence, preface: opening.preface, job: PIPELINE_REPAIR, ...opt("pushTo", pushTo) };
        return startCiFix(repair, fix, { mode: opening.resume });
    };
    const outcome = await orElse(repair, begin(), undefined, NOT_STARTED, at);
    if (outcome === undefined || outcome.kind === "refused") {
        if (outcome !== undefined) {
            repair.logger.warn({ ...at, cause: outcome.reason }, NOT_STARTED);
        }
        return false;
    }
    const started = outcome.kind === "started";
    if (started) {
        retries.drop(keyOf(project.repo, branch));
    }
    await repair.store.failure(project.repo, branch, (current) =>
        current === undefined
            ? current
            : {
                  ...(started ? { ...withoutRetry(current), retries: 0 } : current),
                  turns: current.turns + (started ? 1 : 0),
                  decisions: [...current.decisions, { kind: "fix-up", conversationId: outcome.conversationId, at: Date.now(), detail: opening.detail }],
              },
    );
    if (started) {
        tell(repair, "ci.repair_started", opening.told, "ok", outcome.conversationId);
        return true;
    }
    return onBusy();
};

// Puts the streak's fix agent on it, with every job its run failed: a fresh conversation named for the run the streak
// began in, or the one after an agent that is gone (`replaced`). Whether the run's jobs reached it, so they are heard.
const startFixer = async (
    repair: Repair,
    project: CiProject,
    streak: CiFailure,
    branch: string,
    runId: number,
    parked: readonly Parked[],
    reason: HandOverReason,
    replaced?: Replaced,
): Promise<boolean> => {
    const names = parked.map(({ job }) => job.name);
    const pushTo = (await repair.pushFixes()) ? branch : undefined;
    return startAttempt(
        repair,
        project,
        streak,
        branch,
        {
            runId,
            jobs: names,
            jobIds: parked.map(({ job }) => job.jobId),
            logs: digestOf(parked.map(({ excerpt }) => excerpt)),
            preface: openingPreface(project, branch, runId, parked, reason, pushTo, replaced),
            detail:
                replaced === undefined
                    ? `Run ${runId} failed ${names.join(", ")}, and put a fix agent on it with all of them; it owns every later failure until main passes.`
                    : `Run ${runId} failed ${names.join(", ")}, and the fix agent before ${replaced.why}: a fresh one took the failure over.`,
            told:
                replaced === undefined
                    ? `${branch} of ${project.repo} started failing in run ${runId}, at ${names.join(", ")}: a fix agent is on it with all of them, and owns every later failure until it passes.`
                    : `${branch} of ${project.repo} still fails, at ${names.join(", ")} in run ${runId}; its fix agent ${replaced.why}, so a fresh one took it over.`,
            ...opt("resume", replaced?.startOver === true ? ("start-over" as const) : undefined),
        },
        // An attempt at this streak's id was already in play (a person's press got there first): it is the fix agent, and
        // hears this run like any later one. Never a second replacement from there.
        async () => {
            const current = (await repair.store.failures())[keyOf(project.repo, branch)];
            return current === undefined ? false : sendOn(repair, project, current, branch, runId, parked, reason, true);
        },
    );
};

// A fresh attempt with everything failing on the branch now, from the streak's record: what replaces a fix agent that is
// gone or refuses words when no run's news is at hand (retryFixer).
const startFresh = (repair: Repair, project: CiProject, streak: CiFailure, branch: string, replaced: Replaced): Promise<boolean> =>
    startAttempt(
        repair,
        project,
        streak,
        branch,
        {
            runId: streak.runId,
            jobs: streak.findings.map(({ text }) => text),
            jobIds: [],
            logs: findingsDigest(streak),
            preface: [`Main's CI is failing on ${branch} of "${project.repo}": ${failingNow(streak)}.`, replacedWords(replaced), ASK_MAIN(branch), owns(branch)].join(" "),
            detail: `The fix agent before ${replaced.why}: a fresh one took the failure over.`,
            told: `${branch} of ${project.repo} still fails; its fix agent ${replaced.why}, so a fresh one took it over.`,
            ...opt("resume", replaced.startOver === true ? ("start-over" as const) : undefined),
        },
        // The attempt in play is named the fix agent, and hears the next news.
        async () => true,
    );

// Words reached the fix agent: a turn they started ends any retry waiting (they are the turn it would have started) and
// is counted when `counted`, and an agent picked up again after a hand-back kept from before is named on it once more.
const afterWords = async (repair: Repair, repo: string, branch: string, fixer: string, started: boolean, counted: boolean): Promise<void> => {
    if (started) {
        retries.drop(keyOf(repo, branch));
    }
    await repair.store.failure(repo, branch, (current) => {
        if (current === undefined) {
            return current;
        }
        const next = started ? withoutRetry(current) : current;
        const turns = current.turns + (counted ? 1 : 0);
        return current.decisions.at(-1)?.kind === "fix-up"
            ? { ...next, turns }
            : {
                  ...next,
                  turns,
                  decisions: [
                      ...current.decisions,
                      { kind: "fix-up", conversationId: fixer, at: Date.now(), detail: "Picked up again: the fix agent owns main's failure until it passes." },
                  ],
              };
    });
};

// A refusal the daemon answered (a conversation that will not take words), told from a door that never answered.
const AnsweredSchema = z.object({ status: z.number() });

// The words said to the fix agent as one message, through POST /agent, under this extension's repair job, named as the errand it
// is (the chat draws it as the sandbox's, not the owner's bubble). Naming no model: a run this extension starts on its own
// runs on the setup the owner gave the job, whatever it names (2026-12-14; until then each message named the model the
// agent's card showed). Undefined when the daemon could not be reached, which is tried again with the next news.
const sayTo = async (repair: Repair, agent: AgentSummary, prompt: string): Promise<{ readonly delivered: string } | { readonly refused: string } | undefined> => {
    const turn: AgentRun = {
        conversationId: agent.id,
        prompt,
        errand: "ci-fix-nudge",
        job: PIPELINE_REPAIR,
    };
    try {
        return await repair.daemon.say(turn);
    } catch (error) {
        if (AnsweredSchema.safeParse(error).success) {
            return { refused: errorMessage(error) };
        }
        repair.logger.warn({ fixer: agent.id, err: errorMessage(error) }, "ci repair: the failure could not be said to the fix agent");
        return undefined;
    }
};

// Says a run's failures to the streak's fix agent as one message. An agent gone, archived or refusing words is replaced
// by a fresh attempt (never from inside a replacement: `nested`), and only a person's stop hands the failure over.
// Whether they reached an agent, so they are heard.
const sendOn = async (
    repair: Repair,
    project: CiProject,
    streak: CiFailure,
    branch: string,
    runId: number,
    parked: readonly Parked[],
    reason: HandOverReason,
    nested = false,
): Promise<boolean> => {
    const fixer = fixerOf(streak);
    const read = fixer === undefined ? { agent: undefined } : await readAgent(repair, fixer);
    if (read === undefined) {
        return false;
    }
    const { agent } = read;
    if (agent === undefined || agent.archivedAt !== undefined) {
        return nested ? false : startFixer(repair, project, streak, branch, runId, parked, reason, { fixer, why: agent === undefined ? "is gone" : "was archived" });
    }
    if (endingOf(agent) === "stopped") {
        await handOver(repair, project.repo, branch, agent.id);
        return false;
    }
    const pushTo = (await repair.pushFixes()) ? branch : undefined;
    const receipt = await sayTo(repair, agent, followUp(project, streak, branch, runId, parked, reason, pushTo));
    if (receipt === undefined) {
        return false;
    }
    if ("refused" in receipt) {
        repair.logger.warn({ fixer: agent.id, cause: receipt.refused }, "ci repair: the fix agent would not take the newest failure");
        return nested
            ? false
            : startFixer(repair, project, streak, branch, runId, parked, reason, { fixer: agent.id, why: "would not take the newest failure", startOver: true });
    }
    // A run whose earlier failures were already heard has had its turn: the rest of it is part of the same one.
    const started = receipt.delivered !== "steered";
    await afterWords(repair, project.repo, branch, agent.id, started, started && !streak.heard.some((heard) => heard.startsWith(`${runId}/`)));
    return true;
};

// What set going again comes to: the agent took the words or is going by itself (`done`), or it will not take them and a
// fresh attempt replaces it (`replace`).
type Resumed = "done" | "replace";

// Sets a fix agent still on the roster going again with everything failing now; a person's stop hands the failure over.
const resumeAgent = async (repair: Repair, project: CiProject, streak: CiFailure, branch: string, agent: AgentSummary): Promise<Resumed> => {
    const { repo } = project;
    const ending = endingOf(agent);
    // Going again by itself already (a person's message, a spent allowance's reopen): nothing to set going.
    if (ending === "going") {
        await repair.store.failure(repo, branch, (current) => (current === undefined ? current : withoutRetry(current)));
        return "done";
    }
    if (ending === "stopped") {
        await handOver(repair, repo, branch, agent.id);
        return "done";
    }
    const pushTo = (await repair.pushFixes()) ? branch : undefined;
    const receipt = await sayTo(repair, agent, resumeWords(project, streak, branch, ending === "broken", pushTo));
    if (receipt === undefined) {
        await bookRetry(repair, repo, branch, "the fix agent could not be reached");
        return "done";
    }
    if ("refused" in receipt) {
        repair.logger.warn({ fixer: agent.id, cause: receipt.refused }, "ci repair: the fix agent would not be set going again");
        return "replace";
    }
    const started = receipt.delivered !== "steered";
    await afterWords(repair, repo, branch, agent.id, started, started);
    repair.logger.info({ repo, branch, fixer: agent.id, ending }, "ci repair: the fix agent was set going again");
    return "done";
};

// Why a fresh attempt takes the failure over from the agent it had.
const replacementFor = (fixer: string | undefined, agent: AgentSummary | undefined): Replaced => {
    if (agent === undefined) {
        return { fixer, why: "is gone" };
    }
    return agent.archivedAt === undefined ? { fixer, why: "would not take words", startOver: true } : { fixer, why: "was archived" };
};

/** A branch's retry came due: its fix agent, whose turn broke off (or that a hand-back kept from before left idle), is set
 *  going again with everything failing now; one gone, archived or refusing words is replaced by a fresh attempt. Nothing
 *  happens once the failure ended, waits for a person, or has no retry on file. */
export const retryFixer = (repair: Repair, repo: string, branch: string): Promise<void> =>
    serially(keyOf(repo, branch), async () => {
        const streak = (await repair.store.failures())[keyOf(repo, branch)];
        if (streak?.retryAt === undefined || waitsForOwner(streak)) {
            return;
        }
        const project = await projectOf(repair, repo);
        if (project === undefined || !(await repair.repairOnLadder())) {
            await repair.store.failure(repo, branch, (current) => (current === undefined ? current : withoutRetry(current)));
            return;
        }
        const fixer = fixerOf(streak);
        const read = fixer === undefined ? { agent: undefined } : await readAgent(repair, fixer);
        if (read === undefined) {
            await bookRetry(repair, repo, branch, "the daemon could not be asked");
            return;
        }
        const { agent } = read;
        const live = agent !== undefined && agent.archivedAt === undefined;
        if (live && (await resumeAgent(repair, project, streak, branch, agent)) === "done") {
            return;
        }
        if (!(await startFresh(repair, project, streak, branch, replacementFor(fixer, agent)))) {
            await bookRetry(repair, repo, branch, "no fresh fix agent could be started");
        }
    });

/** A computer the owner step the fix agent's latest turn ended on waits for has stayed connected again (device-return.ts):
 *  the agent is told so, and that the step may now be its own to do, once per step. Nothing is said once the failure
 *  ended, waits for a person, has another fix agent, or the repair job was taken off the ladder; nor to an agent going already (its
 *  turn ends on what it found), one whose turn broke off (its retry sets it going) or one gone or stopped. */
export const stepReachable = (repair: Repair, repo: string, branch: string, fixer: string, device: string): Promise<void> =>
    serially(keyOf(repo, branch), async () => {
        const streak = (await repair.store.failures())[keyOf(repo, branch)];
        const kept = (await repair.store.ownerSteps())[fixer];
        if (streak === undefined || fixerOf(streak) !== fixer || waitsForOwner(streak) || kept === undefined || kept.woke !== undefined) {
            return;
        }
        const project = await projectOf(repair, repo);
        const agent = project === undefined || !(await repair.repairOnLadder()) ? undefined : (await readAgent(repair, fixer))?.agent;
        const ending = agent === undefined || agent.archivedAt !== undefined ? "gone" : endingOf(agent);
        if (project === undefined || agent === undefined || (ending !== "clean" && ending !== "changed")) {
            return;
        }
        // Taken before it is said, so a return heard meanwhile finds the step woken; let go again when nobody heard it.
        if (!(await repair.store.ownerStepWoke(fixer, kept.at, { device, at: Date.now() }))) {
            return;
        }
        const pushTo = (await repair.pushFixes()) ? branch : undefined;
        const receipt = await sayTo(repair, agent, reachableWords(project, streak, branch, device, kept.step, pushTo));
        if (receipt === undefined || "refused" in receipt) {
            await repair.store.ownerStepWoke(fixer, kept.at, undefined);
            repair.logger.warn({ repo, branch, fixer, device, ...opt("cause", receipt?.refused) }, "ci repair: the fix agent could not be told a computer is back");
            return;
        }
        const started = receipt.delivered !== "steered";
        await afterWords(repair, repo, branch, fixer, started, started);
        repair.logger.info({ repo, branch, fixer, device }, "ci repair: a computer the owner step waited on is back, and the fix agent was told");
    });

// A run's parked jobs less those its fix agent already fixed: failing on nothing but what it was told, in a run of a
// commit older than a fix of its own on the main line since. 2026-12-25: 11 of the 40 failures one agent was sent
// overnight came from runs older than a fix it had landed, and it answered them with a turn that changed nothing. They are
// heard, not told: the next run has the fix in it, and says whether it holds.
const withoutFixed = async (repair: Repair, project: CiProject, streak: CiFailure, branch: string, runId: number, parked: readonly Parked[]): Promise<readonly Parked[]> => {
    const sha = parked.find(({ job }) => job.sha !== undefined)?.job.sha;
    const repeats = parked.flatMap((each) => {
        const at = toldAllAt(streak, each);
        return at === undefined ? [] : [{ each, at }];
    });
    if (sha === undefined || repeats.length === 0) {
        return parked;
    }
    const where = { repo: project.repo, branch, runId };
    const ask = { repo: project.repo, sha, conversations: fixersOf(streak), ...opt("pushed", streak.pushed?.sha) };
    const fixes = await orElse(repair, repair.daemon.untested(ask), [], "ci repair: the fixes a run did not test could not be read", where);
    const newest = Math.max(0, ...fixes.map(({ at }) => at));
    const fixed = new Set(repeats.filter(({ at }) => at < newest).map(({ each }) => each));
    if (fixed.size === 0) {
        return parked;
    }
    const jobs = [...fixed].map(({ job }) => job);
    await repair.store.failure(project.repo, branch, (current) => (current === undefined ? current : withHeard(current, jobs)));
    repair.logger.info({ ...where, sha, jobs: jobs.map(({ name }) => name), fixes: fixes.map((fix) => fix.sha) }, "ci repair: a run older than the fix failed as before, so nobody is told");
    return parked.filter((each) => !fixed.has(each));
};

// Hands a run's parked jobs over as one: to a fix agent started for them, or to the one already on the streak. Nobody is
// told when a later pass ended the failure, it waits for the owner, or the repair job was taken off the ladder meanwhile.
const handOverRun = (repair: Repair, project: CiProject, branch: string, runId: number, reason: HandOverReason): Promise<void> =>
    serially(keyOf(project.repo, branch), async () => {
        const key = batchKeyOf(project.repo, runId);
        const batch = batches.get(key);
        if (batch === undefined) {
            return;
        }
        batches.delete(key);
        try {
            const heard = [...batch.jobs.values()];
            const streak = (await repair.store.failures())[keyOf(project.repo, branch)];
            if (heard.length === 0 || streak === undefined || waitsForOwner(streak) || !(await repair.repairOnLadder())) {
                return;
            }
            const parked = await withoutFixed(repair, project, streak, branch, runId, heard);
            if (parked.length === 0) {
                return;
            }
            const reached =
                fixerOf(streak) === undefined
                    ? await startFixer(repair, project, streak, branch, runId, parked, reason)
                    : await sendOn(repair, project, streak, branch, runId, parked, reason);
            if (reached) {
                await repair.store.failure(project.repo, branch, (current) => (current === undefined ? current : withTold(current, parked, Date.now())));
            }
        } finally {
            release(batch);
        }
    });

// The label an update waiting on a run's parked failures names.
const HOLD_LABEL = "main's CI failures waiting to be handed to its fix agent";

// Parks a failed job, with what is kept of its log, for its run's handover, and starts the clock when it is the first.
const park = (repair: Repair, project: CiProject, job: FailedJob, excerpt: JobExcerpt, read: boolean): void => {
    const key = batchKeyOf(project.repo, job.runId);
    const batch: Batch = batches.get(key) ?? {
        jobs: new Map(),
        timer: setTimeout(() => {
            void orElse(repair, handOverRun(repair, project, job.branch, job.runId, "early"), undefined, "ci repair: a run's failures could not be handed over", {
                repo: project.repo,
                runId: job.runId,
            });
        }, handoverDelayMs),
        // Held until the handover: an update now would drop the batch, which the next activation's replay reads again.
        held: repair.hold(HOLD_LABEL),
    };
    // The clock must not keep a stopping backend alive; a restart hands the run over from the forge's own word instead.
    batch.timer.unref?.();
    batch.jobs.set(job.jobId, { job, excerpt, read });
    batches.set(key, batch);
};

/** One failed job of a main-line branch: begins the branch's streak, and is parked until its run is handed over to the
 *  fix agent (handOverRun). Each job is handled once however many ways it arrives; a fleet failure, and a failure older
 *  than main's newest pass, are not the agent's (main-fleet.ts). With `anyway`, one that only might be the fleet's
 *  is the agent's anyway, its run being some code's failure or one that could not be re-run. */
export const jobFailed = async (repair: Repair, project: CiProject, heardJob: FailedJob, anyway = false): Promise<Verdict> => {
    // A job's own frame may not say what set its run off; the run's own frame, kept as it was heard, does.
    const job = heardJob.trigger === undefined ? { ...heardJob, trigger: repair.knownRun(project.repo, heardJob.runId)?.trigger } : heardJob;
    if (!isMainsOwn(job.trigger) || !isMainLine(project, job.branch)) {
        return "skipped";
    }
    const key = keyOf(project.repo, job.branch);
    return serially(key, async (): Promise<Verdict> => {
        const heard = heardOf(job);
        if (isFleetJob(project.repo, job)) {
            return "fleet";
        }
        const current = (await repair.store.failures())[key];
        if (current?.heard.includes(heard) === true || batches.get(batchKeyOf(project.repo, job.runId))?.jobs.has(job.jobId) === true) {
            return "code";
        }
        // A later run of its workflow already passed: older news than main's own.
        if (((await repair.store.passes(project.repo, job.branch))[workflowOf(job.workflow)] ?? 0) > job.runId) {
            return "skipped";
        }
        // Whole, for the digest; only its end is asked whether the fleet died, as the runner says that last.
        const log = await orElse(repair, repair.daemon.jobLog(project.repo, job.jobId), "", "ci repair: the failed job's log could not be read", {
            repo: project.repo,
            jobId: job.jobId,
        });
        if (await judgedFleet(repair, project, job, log, anyway)) {
            return "fleet";
        }
        // Kept whether or not an agent is sent now: a failure waiting for the owner is the one a person then presses Fix
        // on, and that press reads the log from here (keptJobLog) instead of downloading it a second time.
        const logPath = await orElse(
            repair,
            keepJobLog(repair.logsRoot, { repo: project.repo, runId: job.runId, jobId: job.jobId, name: job.name }, log),
            undefined,
            "ci repair: the failed job's log could not be kept for its fix agent",
            { repo: project.repo, runId: job.runId, jobId: job.jobId },
        );
        const { excerpt, named } = excerptOfJob(job, log, logPath);
        const streak = await repair.store.failure(project.repo, job.branch, (previous) => withJob(previous, job, Date.now(), named));
        if (streak === undefined || waitsForOwner(streak)) {
            return "code";
        }
        if (!(await repair.repairOnLadder())) {
            if (streak.decisions.at(-1)?.kind !== "reported") {
                await decided(repair, project.repo, job.branch, { kind: "reported", at: Date.now(), detail: NOT_ASSIGNED });
            }
            return "code";
        }
        park(repair, project, job, excerpt, named !== undefined);
        return "code";
    });
};

const jobOf = (run: PipelineRun, step: CiFailedStep): FailedJob => ({
    runId: run.runId,
    jobId: step.id,
    name: step.job,
    branch: run.branch,
    workflow: run.workflow,
    sha: run.sha,
    url: run.url,
    step: step.step,
    steps: step.steps,
    reason: step.reason,
    trigger: run.trigger,
    annotations: step.annotations ?? [],
    runner: step.runner,
});

// The failed jobs of a run, in or out of flight; a forge that will not say leaves nothing to act on.
const failedStepsOf = (repair: Repair, project: CiProject, run: PipelineRun): Promise<readonly CiFailedStep[]> =>
    orElse(repair, repair.daemon.failedSteps(project.repo, run.runId), [], "ci repair: the run's failed jobs could not be read", { repo: project.repo, runId: run.runId });

// A passing run takes its workflow off the streak; the last one off ends it. A failure kept before workflows were told
// apart ends at any pass.
const passed = async (repair: Repair, project: CiProject, run: PipelineRun): Promise<void> => {
    const workflow = workflowOf(run.workflow);
    await repair.store.recordPass(project.repo, run.branch, workflow, run.runId);
    await serially(keyOf(project.repo, run.branch), async () => {
        const streak = (await repair.store.failures())[keyOf(project.repo, run.branch)];
        if (streak === undefined) {
            return;
        }
        const failing = Object.keys(streak.workflows);
        const newest = streak.workflows[workflow];
        // A pass of another workflow, or an older one, says nothing of what fails; the stale come off whatever passed.
        if (failing.length > 0 && (newest === undefined || run.runId < newest)) {
            await setDown(repair, project.repo, run.branch, streak, withoutStale(streak, Date.now()), { kind: "unmeasured" });
            return;
        }
        const next = failing.length === 0 ? undefined : withoutWorkflow(streak, workflow);
        await setDown(repair, project.repo, run.branch, streak, next === undefined ? undefined : withoutStale(next, Date.now()), { kind: "passed", run });
    });
};

// A failed run's own word on its workflow: the jobs failing there now are exactly the ones it failed, when no newer run
// of the workflow has failed since.
const failedRun = async (repair: Repair, project: CiProject, run: PipelineRun, failing: readonly string[]): Promise<void> => {
    const workflow = workflowOf(run.workflow);
    const kept = new Set(failing.map((job) => findingOf(workflow, job).id));
    await serially(keyOf(project.repo, run.branch), async () => {
        await repair.store.failure(project.repo, run.branch, (current) =>
            current === undefined || (current.workflows[workflow] ?? 0) > run.runId
                ? current
                : { ...current, findings: current.findings.filter((owed) => owed.source !== workflow || kept.has(owed.id)) },
        );
    });
};

/** A finished run, from its frame on the CI feed or a catch-up: a pass takes its workflow off main's failure, and a failure
 *  hands every failed job not yet heard of to the fixer at once, re-running a run only the fleet failed. */
export const runFinished = async (repair: Repair, run: PipelineRun): Promise<void> => {
    await runnerWaitsHeard(repair, run);
    if (run.status !== "success" && run.status !== "failed" && run.status !== "canceled") {
        return;
    }
    const project = await projectOf(repair, run.repo);
    if (project === undefined || !isMainLine(project, run.branch)) {
        return;
    }
    if (!isMainsOwn(run.trigger)) {
        await notMains(repair, project, run);
        return;
    }
    if (run.status === "success") {
        await passed(repair, project, run);
        return;
    }
    const steps = await failedStepsOf(repair, project, run);
    const verdicts = new Map<number, Verdict>();
    for (const step of steps) {
        verdicts.set(step.id, await jobFailed(repair, project, jobOf(run, step)));
    }
    // Jobs that only might be the fleet's, released as such (main-fleet.ts), judged again as the agent's.
    const settle = async (released: readonly FailedJob[]): Promise<void> => {
        for (const job of released) {
            verdicts.set(job.jobId, await jobFailed(repair, project, job, true));
        }
    };
    // A run some code failed is the agent's, and is not re-run: what only might be the fleet's in it goes to the agent too.
    if ([...verdicts.values()].includes("code")) {
        await codeFailed(repair, run);
        await settle(releaseAmbiguous(run.repo, run.runId, steps.map(({ id }) => id)));
    }
    const failing = steps.filter((step) => verdicts.get(step.id) === "code").map((step) => step.job);
    // Only a failed run ran every verification job whatever the others concluded; a cancelled one says only what passed.
    if (run.status === "failed" && failing.length > 0) {
        await failedRun(repair, project, run, failing);
    }
    await recovered(repair, project, run);
    if (verdicts.size > 0 && [...verdicts.values()].every((verdict) => verdict === "fleet")) {
        const released = await rerunFleet(repair, project, run);
        if (released.length === 0) {
            return;
        }
        await settle(released);
    }
    await handOverRun(repair, project, run.branch, run.runId, "finished");
};

// What a run that did not pass whole still says of main's failure (main-streak.ts withRecovered): the jobs that passed
// in it are fixed, and the failure ends once no job that failed on it is left.
const recovered = async (repair: Repair, project: CiProject, run: PipelineRun): Promise<void> => {
    const passedJobs = await orElse(repair, repair.daemon.passedJobs(project.repo, run.runId), [], "ci repair: the run's passed jobs could not be read", {
        repo: project.repo,
        runId: run.runId,
    });
    await serially(keyOf(project.repo, run.branch), async () => {
        const streak = (await repair.store.failures())[keyOf(project.repo, run.branch)];
        if (streak !== undefined) {
            const next = withRecovered(streak, { workflow: workflowOf(run.workflow), runId: run.runId, passed: passedJobs }, Date.now());
            await setDown(repair, project.repo, run.branch, streak, next, { kind: "recovered", run });
        }
    });
};

// Drops the repository's jobs parked for their run's handover that `drop` names; a run's clock stops once none of its
// jobs is left.
const unpark = (repo: string, drop: (parked: Parked) => boolean): void => {
    for (const [key, batch] of batches) {
        if (!key.startsWith(`${repo}\n`)) {
            continue;
        }
        for (const [jobId, parked] of batch.jobs) {
            if (drop(parked)) {
                batch.jobs.delete(jobId);
            }
        }
        if (batch.jobs.size === 0) {
            release(batch);
            batches.delete(key);
        }
    }
};

// A run on the main line that is none of main's CI (isMainsOwn): whatever it failed is nobody's, and a job of it heard
// before its run was known for what it is (its own frame) comes off again.
const notMains = (repair: Repair, project: CiProject, run: PipelineRun): Promise<void> =>
    serially(keyOf(project.repo, run.branch), async () => {
        unpark(project.repo, ({ job }) => job.runId === run.runId);
        const streak = (await repair.store.failures())[keyOf(project.repo, run.branch)];
        const workflow = workflowOf(run.workflow);
        if (streak?.workflows[workflow] !== undefined) {
            await setDown(repair, project.repo, run.branch, streak, withoutWorkflow(streak, workflow), { kind: "unmeasured" });
        }
    });

/** A person took a workflow off a failing main-line branch, or the whole failure when none is named (the board's
 *  `forget`): what is parked of it is dropped too, and a later failure of it begins again. Whether there was anything to
 *  take off. */
export const forgetFailure = (repair: Repair, target: { readonly repo: string; readonly branch: string; readonly workflow?: string | undefined }): Promise<boolean> =>
    serially(keyOf(target.repo, target.branch), async () => {
        const streak = (await repair.store.failures())[keyOf(target.repo, target.branch)];
        const { workflow } = target;
        if (streak === undefined || (workflow !== undefined && streak.workflows[workflow] === undefined)) {
            return false;
        }
        unpark(target.repo, ({ job }) => job.branch === target.branch && (workflow === undefined || workflowOf(job.workflow) === workflow));
        await setDown(repair, target.repo, target.branch, streak, workflow === undefined ? undefined : withoutWorkflow(streak, workflow), { kind: "set-aside" });
        repair.logger.info({ repo: target.repo, branch: target.branch, workflow }, "ci repair: a person set main's failure aside");
        return true;
    });

/** A run still going: every job that already failed is parked for the run's handover. */
const runInFlight = async (repair: Repair, project: CiProject, run: PipelineRun): Promise<void> => {
    if (!isMainLine(project, run.branch)) {
        return;
    }
    for (const step of await failedStepsOf(repair, project, run)) {
        await jobFailed(repair, project, jobOf(run, step));
    }
};

/** One frame of the CI feed: a finished run, or a job that failed with what the forge said of it (its own webhook, or
 *  the poller where none is live), which is the fix agent's at once. A job that passed, and one allowed to fail (no
 *  `failed`), is none of this. */
export const heardCi = async (repair: Repair, event: CiFeedEvent): Promise<void> => {
    if (event.kind === "run") {
        await runFinished(repair, event.run);
        return;
    }
    // (2026-12-15) An issue or pull request that moved is the forge-inbox extension's, never main's fix agent's.
    if (event.kind !== "job" || event.failed === undefined) {
        return;
    }
    const project = await projectOf(repair, event.repo);
    if (project === undefined) {
        return;
    }
    await jobFailed(repair, project, {
        runId: event.runId,
        jobId: event.failed.jobId,
        name: event.job,
        branch: event.branch,
        workflow: event.workflow,
        sha: event.sha,
        url: event.url,
        step: event.failed.step,
        steps: event.failed.steps,
        reason: event.failed.reason,
        trigger: event.failed.trigger,
        annotations: event.failed.annotations,
        runner: event.failed.runner,
    });
};

// The commit a fix agent's closing line says it pushed, kept on its failure for the board.
const keepPushed = async (repair: Repair, repo: string, branch: string, fixer: string, closing: string | undefined): Promise<void> => {
    const sha = closing === undefined ? undefined : pushedShaOf(closing);
    if (sha === undefined) {
        return;
    }
    await repair.store.failure(repo, branch, (current) => (current === undefined ? current : { ...current, changed: true, pushed: { sha, at: Date.now() } }));
    repair.logger.info({ repo, branch, fixer, sha }, "ci repair: the fix agent pushed its fix");
};

// What a fix agent's ended turn leaves the failure with, under the branch's lock: its retry booked (or, already on file,
// armed again, since an activation reads every idle fix agent), a clean turn's slate wiped, or a person's stop handed over.
const settleEnding = async (repair: Repair, repo: string, branch: string, streak: CiFailure, fixer: string, agent: AgentSummary | undefined): Promise<void> => {
    const ending = agent === undefined || agent.archivedAt !== undefined ? "gone" : endingOf(agent);
    if (ending === "gone" || ending === "broken") {
        if (streak.retryAt === undefined) {
            await bookRetry(repair, repo, branch, ending === "gone" ? "the fix agent is gone or archived" : (agent?.status ?? ending));
        } else {
            armRetry(repair, repo, branch, streak.retryAt);
        }
    } else if (ending === "changed" || ending === "clean") {
        retries.drop(keyOf(repo, branch));
        await repair.store.failure(repo, branch, (current) =>
            current === undefined ? current : { ...withoutRetry(current), retries: 0, changed: current.changed || ending === "changed" },
        );
    } else if (ending === "stopped") {
        await handOver(repair, repo, branch, fixer);
    }
};

/** A turn of a conversation this extension started settled: the fix agent's. The commit it says it pushed is kept; a turn
 *  that changed something is noted; one that broke off (failed, cut off) books its retry; an agent gone or archived
 *  books a fresh attempt the same way; a person's stop hands the failure over. A turn that changed nothing is the end of
 *  nothing: the next news wakes it. A turn the sandbox runs again by itself is not over yet. */
export const fixerSettled = async (repair: Repair, settled: Pick<RunSettled, "conversationId"> & Partial<Pick<RunSettled, "closing">>): Promise<void> => {
    // Every fix agent is a CI fix conversation (startCiFix); any other turn is none of this.
    if (!isCiFixConversationId(settled.conversationId)) {
        return;
    }
    const found = Object.entries(await repair.store.failures()).find(([, streak]) => fixerOf(streak) === settled.conversationId);
    if (found === undefined) {
        return;
    }
    const [key] = found;
    const [repo = "", branch = ""] = key.split("\n");
    await serially(key, async () => {
        const streak = (await repair.store.failures())[key];
        if (streak === undefined || fixerOf(streak) !== settled.conversationId) {
            return;
        }
        await keepPushed(repair, repo, branch, settled.conversationId, settled.closing);
        const read = await readAgent(repair, settled.conversationId);
        if (read === undefined) {
            return;
        }
        if (waitsForOwner(streak)) {
            await liftedStop(repair, repo, branch, settled.conversationId, read.agent);
            return;
        }
        await settleEnding(repair, repo, branch, streak, settled.conversationId, read.agent);
    });
};

// A person stopped the fix agent and later set it going in its own chat: that turn, once it ends any way but stopped,
// gives the failure back to it, as a Fix press would.
const liftedStop = async (repair: Repair, repo: string, branch: string, fixer: string, agent: AgentSummary | undefined): Promise<void> => {
    const ending = agent === undefined || agent.archivedAt !== undefined ? "gone" : endingOf(agent);
    if (ending === "gone" || ending === "stopped" || ending === "going") {
        return;
    }
    await decided(repair, repo, branch, { kind: "fix-up", conversationId: fixer, at: Date.now(), detail: "A person set the fix agent going again: it carries on until main passes." });
    repair.logger.info({ repo, branch, fixer }, "ci repair: a person set the stopped fix agent going again");
};

/** A person pressed Fix on a run of a failing main-line branch: the streak's fix agent is theirs to continue, with its turns
 *  back. The id its attempts share (named for the run the streak began in, whose newest attempt the press continues),
 *  or undefined when the run is no part of a streak. */
export const streakFixerFor = async (repair: Repair, run: Pick<PipelineRun, "repo" | "branch">): Promise<string | undefined> => {
    // A streak is only ever begun on a main-line branch (jobFailed), so having one is the branch's answer.
    const streak = (await repair.store.failures())[keyOf(run.repo, run.branch)];
    return streak === undefined ? undefined : ciFixBase(run.repo, streak.firstRunId, await knownConversationIds(repair));
};

/** The branch's other failing workflows, each by its newest failed run: what a press on one run of a failing main also
 *  hands the fix agent. The banner names every workflow failing, so a press that read only the run it sat on fixed the
 *  Nightly while CI went on failing. Empty when the branch has no failure, or the run is its only workflow's. */
export const streakRunsBeside = async (
    repair: Pick<Repair, "store">,
    run: Pick<PipelineRun, "repo" | "branch" | "runId">,
): Promise<readonly { readonly workflow: string; readonly runId: number }[]> => {
    const streak = (await repair.store.failures())[keyOf(run.repo, run.branch)];
    return Object.entries(streak?.workflows ?? {})
        .filter(([, runId]) => runId !== run.runId)
        .map(([workflow, runId]) => ({ workflow, runId }));
};

/** Starts a manual attempt under the handover's lock, then records exactly which failures reached it: every job of every
 *  run its prompt carried. A busy or refused start consumes nothing; later jobs remain parked for the automatic handover. */
export const fixPressed = (
    repair: Pick<Repair, "store">,
    run: Pick<PipelineRun, "repo" | "branch">,
    jobs: readonly { readonly runId: number; readonly jobId: number }[],
    start: () => Promise<ProblemAttempt>,
): Promise<ProblemAttempt> =>
    serially(keyOf(run.repo, run.branch), async () => {
        const outcome = await start();
        if (outcome.kind !== "started") {
            return outcome;
        }
        const press = { jobs, conversationId: outcome.conversationId, at: Date.now() };
        retries.drop(keyOf(run.repo, run.branch));
        await repair.store.failure(run.repo, run.branch, (current) => (current === undefined ? current : withFixPressed(current, press)));
        unpark(run.repo, ({ job }) => jobs.some((handed) => handed.runId === job.runId && handed.jobId === job.jobId));
        return outcome;
    });

/** Every main-line branch failing right now, as the board's runs read serves it. */
export const mainFailures = async (repair: Pick<Repair, "store">): Promise<CiMainFailure[]> => Object.entries(await repair.store.failures()).map(mainFailureOf);

// Runs listed for each main line at activation and after a gap in the event stream: what main did while this backend was
// not hearing it.
const RUNS_LISTED = 15;

// What main did while nothing was heard: each kept failure's fix agent may have ended its turn, a run may have failed or
// passed meanwhile. The runs since a streak began are read again; on a main line with none, the runs finished after the
// newest one taken are, and on one never caught up the newest is taken without reading anything (a fresh install fixes
// nothing CI failed before it).
const caughtUp = async (repair: Repair, project: CiProject, streaks: Readonly<Record<string, CiFailure>>): Promise<void> => {
    const runs = await orElse(repair, repair.daemon.listRuns(project.repo, RUNS_LISTED), [], "ci repair: runs not listed, main's failure waits for the next run", {
        repo: project.repo,
    });
    const newest = Math.max(0, ...runs.map(({ runId }) => runId));
    const taken = await repair.store.caughtUp(project.repo);
    const since = (branch: string): number | undefined => streaks[keyOf(project.repo, branch)]?.firstRunId ?? (taken === undefined ? undefined : taken + 1);
    // Oldest first, as they happened.
    for (const run of runs.filter((candidate) => isMainLine(project, candidate.branch)).toReversed()) {
        const from = since(run.branch);
        if (from === undefined || run.runId < from) {
            continue;
        }
        await (isPipelineInFlight(run.status) ? runInFlight(repair, project, run) : runFinished(repair, run));
    }
    if (newest > 0) {
        await repair.store.catchUp(project.repo, newest);
    }
};

// A retry on file is armed again for when it is due, and a failure handed back before 2026-12-04 (turns spent, a turn
// that changed nothing or broke off, an agent gone) is due now: nobody waits on such a hand-back any more, and with no
// new failure on its way its agent would never hear of it.
const resumeRetry = async (repair: Repair, repo: string, branch: string): Promise<void> => {
    const streak = (await repair.store.failures())[keyOf(repo, branch)];
    if (streak === undefined || waitsForOwner(streak)) {
        return;
    }
    if (streak.retryAt !== undefined) {
        armRetry(repair, repo, branch, streak.retryAt);
        return;
    }
    if (streak.decisions.at(-1)?.kind === "spent" && (await repair.repairOnLadder())) {
        const due = Date.now();
        await repair.store.failure(repo, branch, (current) => (current === undefined ? current : { ...current, retryAt: due }));
        armRetry(repair, repo, branch, due);
        repair.logger.info({ repo, branch }, "ci repair: a failure handed back before its agent owned it is picked up again");
    }
};

/** At activation, and after a gap in the event stream: each failure kept, whose fix agent's turn may have ended while
 *  nothing was heard, its retry on file, and each main line's runs since (caughtUp). */
export const resumeMainFixer = async (repair: Repair): Promise<void> => {
    await resumeRunnerWaits(repair);
    const streaks = await repair.store.failures();
    const projects = await repair.daemon.mainLines();
    for (const [key, streak] of Object.entries(streaks)) {
        const [repo = "", branch = ""] = key.split("\n");
        const fixer = fixerOf(streak);
        const agent = fixer === undefined ? undefined : await orElse(repair, repair.daemon.agent(fixer), undefined, "ci repair: the fix agent could not be read", { fixer });
        if (fixer !== undefined && (agent === undefined || !runningOf(agent))) {
            await fixerSettled(repair, { conversationId: fixer });
        }
        await resumeRetry(repair, repo, branch);
        const project = projects.find((candidate) => candidate.repo === repo);
        if (project === undefined) {
            continue;
        }
        // A failure kept before workflows were timed apart learns its times from the forge, once.
        const learned = await timedApart(repair, project, branch, streak);
        await serially(key, async () => {
            const current = (await repair.store.failures())[key];
            if (current !== undefined) {
                await setDown(repair, repo, branch, current, withLearnedSpans(current, learned, Date.now()), { kind: "unmeasured" });
            }
        });
    }
    for (const project of projects) {
        await caughtUp(repair, project, streaks);
    }
};

/** The newest run whose news was taken for its repository, so the next catch-up starts after it. */
export const taken = (repair: Pick<Repair, "store">, event: CiFeedEvent): Promise<void> =>
    event.kind === "run" && !isPipelineInFlight(event.run.status) ? repair.store.catchUp(event.run.repo, event.run.runId) : Promise.resolve();

/** Test seam, and the deactivation's: forget what only this process holds, as a restart does; the failures on file stay. */
export const resetMainFixer = (options: { readonly handoverDelayMs?: number; readonly retryFirstMs?: number } = {}): void => {
    serially = keyedLock<string>();
    resetMainFleet();
    for (const batch of batches.values()) {
        release(batch);
    }
    batches.clear();
    retries.clear();
    handoverDelayMs = options.handoverDelayMs ?? HANDOVER_DELAY_MS;
    retryFirstMs = options.retryFirstMs ?? RETRY_FIRST_MS;
};
