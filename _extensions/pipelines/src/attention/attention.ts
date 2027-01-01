import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { CiFixPush, CiOwnerStep, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { fixStance } from "@intentic/sandbox-contract/state/fix-stance";
import { bumpsVersions } from "@intentic/sandbox-contract/state/fixes/version-bump";
import { branchGoneQuiet, branchKey, type FailureStreak, failureStreaks, openFailures, releaseFailures, supersededBy } from "../ciStreaks";
import { branchFixes, fixesByRun, ownerStepOf, pushOf } from "../fixes/ciFixes";
import type { BoardRuns, RunnerFailure } from "../backendRoutes";
import { coveredRuns, failingSince, type MainFailureStory, mainFailuresOf, storyOf } from "../fixes/mainFailures";

/* WHAT CI OWES THE READER, as the rail tile counts it. A failure is not by itself a reason to call somebody: one an agent
   is working, one waiting on its allowance, one a new run is measuring needs nobody, and a tile that stays red over them
   teaches the reader to stop looking (2026-11-12: a release failure two agents had worked kept the tile at "1" for
   hours, with nothing to do on the board but press Fix a third time). So each breakage is read for its next move, and
   only one that is the reader's counts. The rest ride the tile's running mark. */

type OwedKind =
    // Failed, and nobody is on it: no fix agent, or main's repair job is on no rung of the model ladder.
    | `unowned`
    // A fix agent was on it and stopped without a fix, or handed it back.
    | `handed-back`
    // The fix agent waits on the reader: a question, a plan, a permission, a setup.
    | `answer`
    // A fix is written and held on the agent's branch, waiting for review.
    | `review`
    // The fix is in the workspace and has not been measured: commit and push it (a release: release again).
    | `push`
    // The fix agent says no commit fixes it: a step outside the repository is the reader's (owner-steps.ts).
    | `outside`
    // The fix is pushed and nothing on its way measures it.
    | `stalled`
    // (2026-12-22) The CI runners failed it rather than the code, and no re-run is left: an agent has nothing to fix.
    | `runners`
    // (2026-12-22) Runs nothing has picked up for hours: no runner of theirs is up.
    | `no-runner`;

// One breakage whole, as the tile counts it and the Inbox lists it: its next move, or `handled` where it needs nobody
// right now (a fix agent working or waiting, main's fix agent between its turns, auto-fix about to start, a run measuring,
// a run the CI runners failed that goes again by itself), the fix agent speaking for it, and the failed run a Fix acts on
// and a row opens the graph of.
export interface Breakage {
    readonly repo: string;
    readonly branch: string;
    readonly kind: OwedKind | `handled`;
    // A release's failure (a tag), whose landed fix is measured by the next release rather than by a push.
    readonly release: boolean;
    // A failing main line the backend tracks: a Fix on it continues main's one fix agent, whose turns are the repair job's.
    readonly main: boolean;
    // The step outside the repository, in the agent's words, for `outside`.
    readonly step?: string | undefined;
    readonly agent?: AgentSummary | undefined;
    // That agent pushed its fix itself, which its card alone reads as a turn that changed nothing.
    readonly pushed?: boolean;
    // The newest failed run, while the board still lists it; for `no-runner`, the newest run in the queue.
    readonly run?: PipelineRun | undefined;
    // When it started failing.
    readonly since: number;
    // `handled` because its jobs, which the runners failed, are re-run by themselves then.
    readonly rerunAt?: number | undefined;
    // `handled` with a fix in: `measuring`, a run of what failed is going or on its way, and its pass clears this;
    // `failed-again`, a newer run failed on the fix, and its agent is sent that failure by itself.
    readonly fixed?: `measuring` | `failed-again` | undefined;
    // How many runs wait, for `no-runner`.
    readonly queued?: number | undefined;
}

// How long a fix its agent pushed itself may go without a run answering for it. The push's own run starts within minutes,
// and is another commit's, with a story of its own; what takes hours is a fix in another repository, which reaches the
// branch when a scheduled bump next moves its pin. Past a day nothing is on its way.
const PUSH_MEASURED_MS = 24 * 60 * 60_000;

// How long a run may wait for a runner before its queue is stuck. The fleet's busiest hour keeps one waiting well under
// this; on 2026-12-22 every runner of a repository was down for sixteen hours, eight pushes of main went unchecked, and
// nothing on the board said more than "queued". Past a week the forge itself has lost the run.
const NO_RUNNER_MS = 3 * 60 * 60_000;
const QUEUE_LOST_MS = 7 * 24 * 60 * 60_000;

// Each repository's stuck queue, as one breakage whatever the branches: what is missing is a runner, not a fix.
const stuckQueues = (runs: readonly PipelineRun[], now: number): Breakage[] => {
    const stuck = runs.filter((run) => run.status === `queued` && now - run.createdAt > NO_RUNNER_MS && now - run.createdAt < QUEUE_LOST_MS);
    return [...Map.groupBy(stuck, (run) => run.repo).entries()].flatMap(([repo, waiting]) => {
        const [newest] = waiting.toSorted((a, b) => b.createdAt - a.createdAt);
        return newest === undefined
            ? []
            : [
                  {
                      repo,
                      branch: newest.branch,
                      kind: `no-runner` as const,
                      release: false,
                      main: false,
                      run: newest,
                      since: Math.min(...waiting.map((run) => run.createdAt)),
                      queued: waiting.length,
                  },
              ];
    });
};

// What the fix agents said as they ended: their steps outside the repository, and the commits they pushed.
interface Closings {
    readonly steps: readonly CiOwnerStep[] | undefined;
    readonly pushes: readonly CiFixPush[] | undefined;
    // The clock; absent, a push never counts as unmeasured.
    readonly now: number | undefined;
}

// A fix agent's next move, or `handled` when it has none for the reader.
const agentOwes = (agent: AgentSummary | undefined, { steps, pushes, now }: Closings): OwedKind | `handled` => {
    if (agent === undefined) {
        return `unowned`;
    }
    if (ownerStepOf(agent, steps) !== undefined) {
        return `outside`;
    }
    const push = pushOf(agent, pushes);
    if (push !== undefined) {
        return now !== undefined && now - push.at > PUSH_MEASURED_MS ? `stalled` : `handled`;
    }
    switch (fixStance(agent).kind) {
        case `working`:
        case `waiting`:
            return `handled`;
        case `needs-you`:
            return `answer`;
        case `ready`:
            return `review`;
        case `landed`:
            return `push`;
        default:
            return `handed-back`;
    }
};

// A failing main's story (mainFailures.ts) as the reader's move: the banner's sentence and the tile agree by construction.
const STORY_OWES = {
    working: `handled`,
    proving: `handled`,
    collecting: `handled`,
    waiting: `handled`,
    // Main's fix agent owns the failure until the branch passes (since 2026-12-04): between its turns it goes again by
    // itself after a failed one, waits for the run its own push sets off, or waits for the next failure, which wakes it.
    retrying: `handled`,
    pushed: `handled`,
    ended: `handled`,
    // Auto-fix hands the run over once it finishes: somebody is about to be on it.
    unassigned: `handled`,
    // Later failures go to the same agent by themselves.
    "failed-again": `handled`,
    needsYou: `answer`,
    ready: `review`,
    landed: `push`,
    stalled: `stalled`,
    outside: `outside`,
    // A person stopped the agent (an older daemon also handed it back by itself): it waits for them.
    waits: `handed-back`,
    reported: `unowned`,
} as const satisfies Readonly<Record<MainFailureStory, OwedKind | `handled`>>;

// What a landed or pushed fix on a main line waits for, by the same story.
const STORY_FIXED: Partial<Record<MainFailureStory, Breakage["fixed"]>> = {
    proving: `measuring`,
    pushed: `measuring`,
    collecting: `failed-again`,
    "failed-again": `failed-again`,
};

// The agent that speaks for a breakage of failed runs: the most recently active of their own fix agents, else an ongoing
// fix started from an older run of the same branch (ciFixes.ts, branchFixes).
const agentFor = (
    failed: readonly PipelineRun[],
    fixes: ReadonlyMap<PipelineRun, AgentSummary>,
    branchFix: AgentSummary | undefined,
): AgentSummary | undefined =>
    failed
        .flatMap((run) => fixes.get(run) ?? [])
        .toSorted((a, b) => b.updatedAt - a.updatedAt)
        .at(0) ?? branchFix;

// A failing branch that is no main line of the backend's, or whose failure the backend put down to the CI runners.
const branchBreakage = (
    { repo, branch, since }: FailureStreak,
    failed: readonly PipelineRun[],
    agent: AgentSummary | undefined,
    closings: Closings,
    runnerFailures: readonly RunnerFailure[],
): Breakage => {
    const base = { repo, branch, since, release: false, main: false };
    const kind = agentOwes(agent, closings);
    const newestFirst = failed.toSorted((a, b) => b.createdAt - a.createdAt);
    const byRunners = (run: PipelineRun): RunnerFailure | undefined => runnerFailures.find((failure) => failure.repo === run.repo && failure.runId === run.runId);
    const byCode = newestFirst.find((run) => byRunners(run) === undefined);
    // Nothing in the code failed: the runs go again by themselves, or the runners are the reader's to look at.
    if (byCode === undefined && newestFirst.length > 0 && (kind === `unowned` || kind === `handed-back`)) {
        const reruns = newestFirst.flatMap((run) => byRunners(run)?.retryAt ?? []);
        return reruns.length > 0
            ? { ...base, kind: `handled`, run: newestFirst[0], rerunAt: Math.min(...reruns) }
            : { ...base, kind: `runners`, run: newestFirst[0] };
    }
    return {
        ...base,
        kind,
        step: ownerStepOf(agent, closings.steps),
        agent,
        pushed: pushOf(agent, closings.pushes) !== undefined,
        fixed: kind === `handled` && pushOf(agent, closings.pushes) !== undefined ? `measuring` : undefined,
        run: byCode ?? newestFirst[0],
    };
};

/** Every breakage, owed or handled, in the order read: failing main lines, other branches, releases, stuck queues. `now` is
 *  the clock, for a branch gone quiet (ciStreaks.ts), a push nothing measured and a queue nothing takes; absent, none ages. */
export const ciAttention = (
    { runs, failures, ownerSteps: steps, pushes, runnerFailures = [], releaseAgents }: Omit<BoardRuns, "repos">,
    agents: readonly AgentSummary[],
    now?: number,
): Breakage[] => {
    const closings: Closings = { steps, pushes, now };

    // A failing main line is the daemon's (main-fixer.ts): it tracks each workflow and keeps the one fix agent, so its
    // story is the word, and the branch's per-commit reading below stands aside for it.
    const superseded = supersededBy(runs);
    const mains = mainFailuresOf(failures, agents, runs, steps).map((view): Breakage => {
        const story = storyOf(view, coveredRuns(view.failure, runs, superseded), runs);
        return {
            repo: view.failure.repo,
            branch: view.failure.branch,
            kind: STORY_OWES[story],
            fixed: STORY_FIXED[story],
            release: false,
            main: true,
            step: view.ownerStep,
            agent: view.fixer,
            run: view.run,
            since: failingSince(view.failure),
        };
    });

    const fixes = fixesByRun(runs, agents, releaseAgents);
    const byBranch = branchFixes(fixes);
    const mainKeys = new Set(mains.map(branchKey));
    const open = Map.groupBy(openFailures(runs), branchKey);
    const quiet = now === undefined ? () => false : branchGoneQuiet(runs, now);
    const branches = failureStreaks(runs).flatMap((streak): Breakage[] => {
        const key = branchKey(streak);
        if (mainKeys.has(key)) {
            return [];
        }
        const failed = open.get(key) ?? [];
        const agent = agentFor(failed, fixes, byBranch.get(key)?.agent);
        // A branch a week quiet with nobody on it is left behind (a merged or closed pull request), not the reader's
        // move. One a fix agent was put on still speaks through its agent: a review or a push waits however long it waits.
        return agent === undefined && quiet(streak.repo, streak.branch) ? [] : [branchBreakage(streak, failed, agent, closings, runnerFailures)];
    });

    const releases = [...releaseFailures(runs)].map((run): Breakage => {
        const agent = fixes.get(run);
        const kind = agentOwes(agent, closings);
        return {
            repo: run.repo,
            branch: run.branch,
            kind,
            fixed: kind === `handled` && pushOf(agent, pushes) !== undefined ? `measuring` : undefined,
            release: true,
            main: false,
            step: ownerStepOf(agent, steps),
            agent,
            pushed: pushOf(agent, pushes) !== undefined,
            run,
            since: run.createdAt,
        };
    });
    return [...mains, ...branches, ...releases, ...(now === undefined ? [] : stuckQueues(runs, now))];
};

/** One breakage's tone, on the tile and in the Inbox: danger only for what is broken with nobody on it; a step, a stall or a
 *  runner to look at, and what an agent is still fixing, is a warning; a review, an answer or a push is ordinary work, and
 *  so is a version bump that failed, which no agent has been tried on: it can wait for the next one (version-bump.ts). */
export const toneOf = ({ kind, branch, main, release }: Pick<Breakage, "kind" | "branch" | "main" | "release">): `danger` | `warning` | `info` => {
    switch (kind) {
        case `unowned`:
            return !main && !release && bumpsVersions(branch) ? `info` : `danger`;
        case `handed-back`:
            return `danger`;
        case `answer`:
        case `review`:
        case `push`:
            return `info`;
        default:
            return `warning`;
    }
};
