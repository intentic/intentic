import type { OwedProblem, Problem } from "@intentic/extension-api";
import { ciFixBase, fixAttemptOf, isCiFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { type CiFeedEvent, isPipelineInFlight, type PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { branchKey, failedSincePass, inFlightOnHead, isTagRef, openFailures, workflowOf } from "../../ciStreaks.js";
import { branchFixes, fixesByRun } from "../../fixes/ciFixes.js";
import { ciFailureEvidence, ciProblem, PIPELINE_FIX } from "../ci-fix.js";
import { opt } from "../opt.js";
import { releasesOwedNow, sameFailure, withReleaseRuns, withSameFailure } from "../release-fixer/release-failures.js";
import { type CiProject, isMainLine, projectOf, type Repair } from "../repair.js";
import { branchPushOf } from "./branch-push.js";

/* A FIX AGENT ON A FAILING BRANCH WITHOUT A PRESS (2026-12-21). Until then only a main line's failure got its agent by
   itself (main-fixer.ts); a failed run on any other branch waited in the Inbox at "failed, nobody is on it" for somebody
   to press Fix with agent: four failed `extension admission` runs on the registry's `bump/intentic.*` branches sat there
   for twelve hours. The sandbox now starts the board's own Fix for such a run, with no browser open, as it does for every
   source of problems (`api.problems`): only while this extension's `pipeline-fix` job is on a rung of the model ladder
   (Sandbox ▸ Agent ▸ Jobs), once per failure, what failed lately, within bounds every source shares. Here is which
   branches are owed one. Main's own repair is another job, `pipeline-repair`, with the same switch of its own: either may
   be on a rung without the other.

   One agent a branch, on the newest failed run of its head commit, read by the rule the Inbox reads it by
   (ciStreaks.ts). Never a main line (main-fixer's), and never a run of a fork's commit: its code
   and what its logs print are a stranger's, and an agent that starts by itself on anybody's words is a way to spend the
   owner's allowance from outside, so only a person's press starts one there. A run the runner failed rather than the
   code starts nobody, as the press refuses it (the board says "Not the code" and offers Re-run). What it starts is the
   press's own turn, as main's fix agent starts its own (no caller, the job's setup).

   (2026-12-22) That agent pushes its fix to the branch itself (branch-push.ts), so a fix that did not work is a new commit
   with a failure of its own, which nobody was ever put on: once per failure no longer ends it. A branch whose last
   TRIES_IN_A_ROW commits each had an agent and failed anyway is the reader's until it passes, and each agent after the
   first is told which came before it. With the setting off, the fix waits on the agent's branch for review, as every one did
   until then.

   (2027-01-01) A failed release gets one too, where until then it waited for a press: a tag is no branch, so its workflow's
   releases are the one failure, read and bounded in release-fixer/release-failures.ts. Its fix always goes through review:
   nobody pushes to a tag. */

// How many commits in a row a branch may fail on with a fix agent put on each before it is left to the reader, and how many
// releases in a row a release workflow may.
const TRIES_IN_A_ROW = 3;

// One failing branch, or release, an agent may start on: the conversation its attempts derive from, when it failed, its
// repository as the core maps it, and the failed run its agent is handed.
interface BranchFailure {
    readonly id: string;
    readonly since: number;
    readonly project: CiProject;
    readonly run: PipelineRun;
    // The fix agents already put on it since it last passed, by conversation id.
    readonly earlier: readonly string[];
    // The earlier release whose agent left a step this one may be waiting on too (release-failures.ts).
    readonly stepFrom?: { readonly runId: number; readonly branch: string } | undefined;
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

/** The failing branches an agent may start on without a press, one candidate a branch: the newest failed run of its
 *  head commit that is the code's. Left out: a main line, a repository no longer mapped, a fork's commit, a branch any
 *  attempt was ever made at on that commit (live, ended or filed away), one with a fix still going from an older run,
 *  one that failed on TRIES_IN_A_ROW commits in a row with an agent on each, and one somebody pushed to since, whose runs
 *  have yet to say whether the failure stands. */
export const branchCandidates = ({ runs, lines, roster, archivedIds, notCode = () => false }: BranchPicture): BranchFailure[] => {
    const known = [...roster.map((agent) => agent.id), ...archivedIds];
    const attemptsAt = (run: PipelineRun): string[] => {
        const base = ciFixBase(run.repo, run.runId, known);
        return known.filter((id) => fixAttemptOf(base, id) !== undefined);
    };
    const tried = (run: PipelineRun): boolean => attemptsAt(run).length > 0;
    // The browser's own readings (ciStreaks.ts, fixes/ciFixes.ts), so a branch the Inbox calls nobody's is one this
    // names, and no other.
    const ongoing = branchFixes(fixesByRun(runs, roster));
    const going = [...inFlightOnHead(runs)];
    const candidates: BranchFailure[] = [];
    for (const [key, failed] of Map.groupBy(openFailures(runs), branchKey)) {
        const project = lines.find((line) => line.repo === failed[0]?.repo);
        if (project === undefined || failed.some((run) => isMainLine(project, run.branch) || run.fork === true || tried(run)) || ongoing.has(key)) {
            continue;
        }
        const newest = failed.filter((run) => !notCode(run)).toSorted((a, b) => b.createdAt - a.createdAt)[0];
        // A newer commit of the branch still running: its runs clear the failure or become it, and say so when they end.
        if (newest === undefined || going.some((run) => branchKey(run) === key && run.sha !== newest.sha)) {
            continue;
        }
        const triedSince = failedSincePass(runs, newest.repo, newest.branch).filter(tried);
        if (new Set(triedSince.map((run) => run.sha)).size >= TRIES_IN_A_ROW) {
            continue;
        }
        candidates.push({
            id: ciFixBase(newest.repo, newest.runId, known),
            since: newest.createdAt,
            project,
            run: newest,
            earlier: [...new Set(triedSince.flatMap(attemptsAt))],
        });
    }
    return candidates;
};

// What an agent is told of the ones before it on a branch, or a release workflow, that still fails; undefined for the first.
const earlierWords = (failing: string, earlier: readonly string[]): string | undefined =>
    earlier.length === 0
        ? undefined
        : `Fix agents already worked on ${failing} since it last passed, and it still fails: ${earlier.join(", ")}. Read what each changed and concluded first (\`agents show <id>\`), so you do not push the same fix again.`;

// A release's agent starts with nobody watching: what a tag is to it, and what it may not do to get the run green.
const releaseWords = ({ branch, workflow }: PipelineRun): string =>
    `${branch} is a release's tag, and no commit is ever added to it: leave the tag where it is, and cut no release yourself. A fix in the code is measured by the next release's run of ${workflowOf(workflow)}.`;

const prefaceOf = ({ run, earlier }: BranchFailure): string | undefined =>
    isTagRef(run.branch)
        ? [earlierWords(`the releases' ${workflowOf(run.workflow)}`, earlier), releaseWords(run)].filter((words) => words !== undefined).join("\n\n")
        : earlierWords(run.branch, earlier);

const runKey = (run: Pick<PipelineRun, "repo" | "runId">): string => `${run.repo}\n${run.runId}`;

export interface BranchFixer {
    /** The failing branches and releases owed an agent now (`api.problems`), each read whole only once one is about to start
     *  on it. */
    readonly owed: () => Promise<readonly OwedProblem[]>;
    /** A frame of the CI feed: a run that finished on a branch that is no main line, or on a release, may have moved what is
     *  owed. */
    readonly heard: (event: CiFeedEvent) => Promise<void>;
    /** A turn settled: a branch whose fix from an older run just ended is owed one again. */
    readonly settled: (conversationId: string) => void;
}

export const branchFixer = (repair: Repair): BranchFixer => {
    const { daemon, logger } = repair;
    const desk = repair.desks[PIPELINE_FIX];
    // Failed runs read as the runner's, not the code's, by repository and run: their logs are not read again each time.
    // Forgotten once the run no longer stands failed (a re-run keeps its id), and with the process.
    const notCode = new Set<string>();

    // A failed run as its agent is handed it; undefined for one the runner failed, whose branch may have another failure
    // that is the code's, and for a release that failed on what an earlier one's agent left a step for, which that agent
    // speaks for from here on.
    const problem = async (failure: BranchFailure): Promise<Problem | undefined> => {
        const { project, run, stepFrom } = failure;
        const evidence = await ciFailureEvidence(repair, project, run.runId);
        if (!evidence.infra && stepFrom !== undefined) {
            const before = { evidence: await ciFailureEvidence(repair, project, stepFrom.runId), branch: stepFrom.branch };
            if (sameFailure({ evidence, branch: run.branch }, before)) {
                await repair.store.changeReleases((releases) => withSameFailure(releases, run, stepFrom.runId));
                logger.info({ repo: run.repo, release: run.branch, sameAs: stepFrom.branch }, "ci release fix: it failed on what an earlier release did, whose step still stands, so no agent was started");
                return undefined;
            }
        }
        if (!evidence.infra) {
            return ciProblem(repair, {
                project,
                runId: run.runId,
                run,
                evidence,
                ...opt("preface", prefaceOf(failure)),
                ...opt("pushBranch", await branchPushOf(repair, project, run)),
            });
        }
        notCode.add(runKey(run));
        logger.info({ repo: run.repo, branch: run.branch, runId: run.runId, reasons: evidence.infraReasons }, "ci branch fix: the runner failed the run, not the code, so no agent was started");
        desk.owedChanged();
        return undefined;
    };

    return {
        owed: async () => {
            const [{ runs }, lines, roster, archivedIds] = await Promise.all([daemon.runs(), daemon.mainLines(), daemon.roster(), daemon.archivedIds()]);
            const failing = new Set(runs.filter((run) => run.status === "failed").map(runKey));
            for (const key of [...notCode].filter((each) => !failing.has(each))) {
                notCode.delete(key);
            }
            const runnersFailed = (run: PipelineRun): boolean => notCode.has(runKey(run));
            const branches = branchCandidates({ runs, lines, roster, archivedIds, notCode: runnersFailed });
            const releases = (await releasesOwedNow(repair, { runs, roster, archivedIds }, TRIES_IN_A_ROW)).flatMap((release): BranchFailure[] => {
                const project = lines.find((line) => line.repo === release.run.repo);
                return project === undefined || runnersFailed(release.run) ? [] : [{ ...release, project, since: release.run.createdAt }];
            });
            return [...branches, ...releases].map((failure) => ({
                id: failure.id,
                since: failure.since,
                title: failure.run.title ?? `${failure.run.repo} ${failure.run.branch}`,
                url: failure.run.url,
                parameters: failure.run.parameters,
                // Somebody is waiting on that branch, or that release, now.
                urgent: true,
                problem: () => problem(failure),
            }));
        },
        heard: async (event) => {
            if (event.kind !== "run") {
                return;
            }
            if (isTagRef(event.run.branch)) {
                await repair.store.changeReleases((releases) => withReleaseRuns(releases, [event.run]));
            }
            if (isPipelineInFlight(event.run.status)) {
                // Going again under the id it failed with: what its logs said then says nothing of how it ends now.
                notCode.delete(runKey(event.run));
                return;
            }
            const project = await projectOf(repair, event.run.repo);
            if (project !== undefined && !isMainLine(project, event.run.branch)) {
                desk.owedChanged();
            }
        },
        settled: (conversationId) => {
            if (isCiFixConversationId(conversationId)) {
                desk.owedChanged();
            }
        },
    };
};
