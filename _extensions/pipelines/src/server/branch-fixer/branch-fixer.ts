import { Delayer, serialLock } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { Disposable } from "@intentic/extension-api";
import { ciFixBase, fixAttemptOf, isCiFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { type CiFeedEvent, isPipelineInFlight, type PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { type AutoFixCandidate, autoFixPicks, jobOnLadder } from "@intentic/sandbox-contract/state/fixes/auto-fix";
import { inFlightOnHead, isTagRef, openFailures } from "../../ciStreaks.js";
import { branchFixes, branchKey, fixesByRun } from "../../fixes/ciFixes.js";
import { ciFailureEvidence, PIPELINE_FIX, startCiFix } from "../ci-fix.js";
import { type CiProject, isMainLine, projectOf, type Repair } from "../repair.js";

/* A FIX AGENT ON A FAILING BRANCH WITHOUT A PRESS (2026-12-21). Until then only a main line's failure got its agent by
   itself (main-fixer.ts); a failed run on any other branch waited in the Inbox at "failed, nobody is on it" for somebody
   to press Fix with agent: four failed `extension admission` runs on the registry's `bump/intentic.*` branches sat there
   for twelve hours. The backend now presses the board's own Fix for such a run, as the extension, with no browser open,
   by the rule every source of findings shares (the contract's state/fixes/auto-fix.ts): only while the owner's `autoRepair` is
   on and this extension's `pipeline-fix` job is on a rung of the model ladder (Sandbox ▸ Agent ▸ Jobs), once per
   failure, what failed in the last three days, a few at a time and a day's ceiling. Main's own repair asks the switch
   alone, as before: a sandbox whose job sits under "Not assigned" keeps it.

   One agent a branch, on the newest failed run of its head commit, read by the rule the Inbox reads it by
   (ciStreaks.ts). Never a main line (main-fixer's), never a release tag, and never a run of a fork's commit: its code
   and what its logs print are a stranger's, and an agent that starts by itself on anybody's words is a way to spend the
   owner's allowance from outside, so only a person's press starts one there. A run the runner failed rather than the
   code starts nobody, as the press refuses it (the board says "Not the code" and offers Re-run). What it starts is the
   press's own turn, as main's fix agent starts its own (no caller, the job's setup): its fix waits on its branch for
   review, and nothing here pushes, re-runs or writes on a forge. */

// How long a pass waits for a burst to end (one push sets off several workflows, each ending in its own frame), and the
// longest a feed that never goes quiet can put it off.
const PASS_DELAY_MS = 10_000;
const PASS_CEILING_MS = 60_000;
let passDelayMs = PASS_DELAY_MS;

// One failing branch a pass may start on: its repository as the core maps it, and the failed run its agent is handed.
export interface BranchFailure {
    readonly project: CiProject;
    readonly run: PipelineRun;
}

export interface BranchPicture {
    // The runs the board shows (GET /ci/runs).
    readonly runs: readonly PipelineRun[];
    // Every repository wired to CI, with its main line (GET /ci/main-lines).
    readonly lines: readonly CiProject[];
    // The live roster, and every other conversation id the sandbox knows: the archive's.
    readonly roster: readonly AgentSummary[];
    readonly archivedIds: readonly string[];
    // Whether a failed run was already read as the runner's rather than the code's; absent, none was.
    readonly notCode?: (run: PipelineRun) => boolean;
}

/** The failing branches the backend may put an agent on by itself, one candidate a branch: the newest failed run of its
 *  head commit that is the code's. Left out: a main line, a repository no longer mapped, a fork's commit, a branch any
 *  attempt was ever made at on that commit (live, ended or filed away), one with a fix still going from an older run,
 *  and one somebody pushed to since, whose runs have yet to say whether the failure stands. */
export const branchCandidates = ({ runs, lines, roster, archivedIds, notCode = () => false }: BranchPicture): AutoFixCandidate<BranchFailure>[] => {
    const known = [...roster.map((agent) => agent.id), ...archivedIds];
    const tried = (run: PipelineRun): boolean => {
        const base = ciFixBase(run.repo, run.runId, known);
        return known.some((id) => fixAttemptOf(base, id) !== undefined);
    };
    // The browser's own readings (ciStreaks.ts, fixes/ciFixes.ts), so a branch the Inbox calls nobody's is one this
    // names, and no other.
    const ongoing = branchFixes(fixesByRun(runs, roster));
    const going = [...inFlightOnHead(runs)];
    const candidates: AutoFixCandidate<BranchFailure>[] = [];
    for (const [key, failed] of Map.groupBy(openFailures(runs), branchKey)) {
        const project = lines.find((line) => line.repo === failed[0]?.repo);
        if (project === undefined || failed.some((run) => isMainLine(project, run.branch) || run.fork === true || tried(run)) || ongoing.has(key)) {
            continue;
        }
        const newest = failed.filter((run) => !notCode(run)).toSorted((a, b) => b.createdAt - a.createdAt)[0];
        // A newer commit of the branch still running: its runs clear the failure or become it, and wake the next pass.
        if (newest === undefined || going.some((run) => branchKey(run) === key && run.sha !== newest.sha)) {
            continue;
        }
        candidates.push({ base: ciFixBase(newest.repo, newest.runId, known), since: newest.createdAt, of: { project, run: newest } });
    }
    return candidates;
};

const runKey = (run: Pick<PipelineRun, "repo" | "runId">): string => `${run.repo}\n${run.runId}`;

// What only this process holds of the starts it made and the logs it read.
interface Memory {
    // When this backend started an agent without a press, for the day's ceiling. A restart forgets the count, never the
    // failures, since one an attempt exists for is not started again.
    readonly started: number[];
    // Failed runs read as the runner's, not the code's, by repository and run: their logs are not read again every pass.
    // Forgotten once the run no longer stands failed (a re-run keeps its id), and with the process.
    readonly notCode: Set<string>;
}

// What became of one pick: its agent started, the run read as the runner's failure rather than the code's, or left as it
// was (an attempt already in play, since a person pressed in between; a start the daemon refused).
type Started = { readonly kind: "started"; readonly conversationId: string } | { readonly kind: "not-code" | "left" };

// The press itself, with nobody pressing.
const start = async (repair: Repair, memory: Memory, { project, run }: BranchFailure): Promise<Started> => {
    const { logger } = repair;
    const where = { repo: run.repo, branch: run.branch, runId: run.runId };
    try {
        const evidence = await ciFailureEvidence(repair, project, run.runId);
        if (evidence.infra) {
            memory.notCode.add(runKey(run));
            logger.info({ ...where, reasons: evidence.infraReasons }, "ci branch fix: the runner failed the run, not the code, so no agent was started");
            return { kind: "not-code" };
        }
        const outcome = await startCiFix(repair, { project, runId: run.runId, run, evidence });
        if (outcome.kind === "busy") {
            logger.info({ ...where, fixer: outcome.conversationId, reason: outcome.reason }, "ci branch fix: an attempt was already in play, so none was started");
            return { kind: "left" };
        }
        memory.started.push(Date.now());
        logger.info({ ...where, fixer: outcome.conversationId }, "ci branch fix: a fix agent was started on a failing branch without a press");
        return { kind: "started", conversationId: outcome.conversationId };
    } catch (error) {
        // No model can serve, the sandbox is full, the daemon is away: the failure stays the reader's to press.
        logger.warn({ ...where, err: errorMessage(error) }, "ci branch fix: the fix agent did not start");
        return { kind: "left" };
    }
};

// One reading of the board and the starts it allows. `again` when a pick turned out to be the runner's: the room it was
// given went unused, and the candidates behind it are read by the next round.
const round = async (repair: Repair, memory: Memory): Promise<{ readonly begun: readonly string[]; readonly again: boolean }> => {
    const { daemon } = repair;
    const [{ runs }, lines, roster, archivedIds] = await Promise.all([daemon.runs(), daemon.mainLines(), daemon.roster(), daemon.archivedIds()]);
    const failing = new Set(runs.filter((run) => run.status === "failed").map(runKey));
    for (const key of [...memory.notCode].filter((each) => !failing.has(each))) {
        memory.notCode.delete(key);
    }
    const candidates = branchCandidates({ runs, lines, roster, archivedIds, notCode: (run) => memory.notCode.has(runKey(run)) });
    const picks = autoFixPicks(candidates, { roster, archivedIds, mine: isCiFixConversationId, started: memory.started, now: Date.now() });
    const outcomes: Started[] = [];
    for (const pick of picks) {
        outcomes.push(await start(repair, memory, pick));
    }
    return {
        begun: outcomes.flatMap((outcome) => (outcome.kind === "started" ? [outcome.conversationId] : [])),
        again: outcomes.some((outcome) => outcome.kind === "not-code"),
    };
};

export interface BranchFixer extends Disposable {
    /** One pass over the board now, after any already running: the conversations it started. */
    readonly pass: () => Promise<readonly string[]>;
    /** A pass soon, one for a burst of reasons; its failure is logged, never thrown. */
    readonly nudge: () => void;
    /** A frame of the CI feed: a run that finished on a branch that is no main line asks for a pass. */
    readonly heard: (event: CiFeedEvent) => Promise<void>;
    /** A turn settled: one of this extension's fix conversations ending frees room for the next. */
    readonly settled: (conversationId: string) => void;
}

export const branchFixer = (repair: Repair): BranchFixer => {
    const { logger } = repair;
    const memory: Memory = { started: [], notCode: new Set() };
    // Never two passes at once: each reads the roster the one before it wrote to.
    const serially = serialLock();
    const soon = new Delayer<void>(passDelayMs, { maxWaitMs: PASS_CEILING_MS, unref: true });
    let disposed = false;

    // The owner's two switches, asked before each reading: the setting, and the job being on a rung.
    const open = async (): Promise<boolean> => !disposed && (await repair.autoRepair()) && jobOnLadder(await repair.daemon.jobs(), PIPELINE_FIX);

    const pass = (): Promise<readonly string[]> =>
        serially(async () => {
            const begun: string[] = [];
            let again = true;
            while (again && (await open())) {
                const went = await round(repair, memory);
                begun.push(...went.begun);
                again = went.again;
            }
            return begun;
        });

    const nudge = (): void => {
        if (disposed) {
            return;
        }
        // Every nudge of a burst shares the one pass, whose failure is said once, here.
        void soon.trigger(async () => {
            try {
                await pass();
            } catch (error) {
                logger.warn({ err: errorMessage(error) }, "ci branch fix: a pass over the failing branches failed");
            }
        });
    };

    return {
        pass,
        nudge,
        heard: async (event) => {
            if (event.kind !== "run" || isTagRef(event.run.branch)) {
                return;
            }
            if (isPipelineInFlight(event.run.status)) {
                // Going again under the id it failed with: what its logs said then says nothing of how it ends now.
                memory.notCode.delete(runKey(event.run));
                return;
            }
            const project = await projectOf(repair, event.run.repo);
            if (project !== undefined && !isMainLine(project, event.run.branch)) {
                nudge();
            }
        },
        settled: (conversationId) => {
            if (isCiFixConversationId(conversationId)) {
                nudge();
            }
        },
        dispose: () => {
            disposed = true;
            soon.dispose();
        },
    };
};

/** Test seam: how long a pass waits for a burst to end, for the fixers made after it. */
export const resetBranchFixer = (options: { readonly passDelayMs?: number } = {}): void => {
    passDelayMs = options.passDelayMs ?? PASS_DELAY_MS;
};
