import { ciFixConversationId, fixAttemptId, legacyCiFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { agentCard, pipelineRun } from "../../testing.js";
import { type BranchPicture, branchCandidates, TRIES_IN_A_ROW } from "./branch-fixer.js";
import type { CiProject } from "../repair.js";

/* Which failing branches a fix agent may start on without a press (2026-12-21): the ones the Inbox would call nobody's,
   one candidate a branch, and never a main line, a release, a fork's commit, or a branch somebody was already put on. */

const WEB: CiProject = { repo: `web`, host: `github`, project: `acme/shop-web`, branches: [`main`], named: true, concluded: [] };

// A run of the `bump/kit` branch unless it says otherwise, on the commit `kit1`.
const onBranch = (runId: number, over: Partial<PipelineRun> = {}): PipelineRun => pipelineRun({ runId, branch: `bump/kit`, sha: `kit1`, workflow: `CI`, ...over });

const candidatesOf = (runs: readonly PipelineRun[], over: Partial<BranchPicture> = {}) => branchCandidates({ runs, lines: [WEB], roster: [], archivedIds: [], ...over });
// The run each candidate's agent would be handed.
const runsOf = (runs: readonly PipelineRun[], over: Partial<BranchPicture> = {}): number[] => candidatesOf(runs, over).map((candidate) => candidate.run.runId);

test("a failed run on a branch nobody is on is a candidate, named as the press would name its agent", () => {
    const failed = onBranch(7, { createdAt: 7_000 });
    expect(candidatesOf([failed])).toEqual([{ id: ciFixConversationId(`web`, 7), since: 7_000, project: WEB, run: failed, earlier: [] }]);
});

test("a main line's failure is main's own fix agent's, and a repository no longer mapped is nobody's", () => {
    expect(runsOf([pipelineRun({ runId: 7, branch: `main` })])).toEqual([]);
    expect(runsOf([onBranch(7, { repo: `gone` })])).toEqual([]);
});

test("a run of a fork's commit waits for a person's press", () => {
    expect(runsOf([onBranch(7, { fork: true })])).toEqual([]);
    // The branch's own commit beside it, on another branch, is still a candidate.
    expect(runsOf([onBranch(7, { fork: true }), onBranch(8, { branch: `feature`, sha: `f1` })])).toEqual([8]);
});

test("a release tag is no branch", () => {
    expect(runsOf([onBranch(7, { branch: `v1.4.0` })])).toEqual([]);
});

test("two workflows failing on one head commit give one candidate, the newest", () => {
    expect(runsOf([onBranch(7, { workflow: `CI` }), onBranch(8, { workflow: `E2E` })])).toEqual([8]);
});

test("a branch any attempt was ever made at on its head commit gives none: live, ended or filed away", () => {
    const failed = [onBranch(7, { workflow: `CI` }), onBranch(8, { workflow: `E2E` })];
    // On the older of the two failed runs, still working.
    expect(runsOf(failed, { roster: [agentCard(ciFixConversationId(`web`, 7))] })).toEqual([]);
    // Ended without a fix: the failure is the reader's now, never started again here.
    expect(runsOf(failed, { roster: [agentCard(ciFixConversationId(`web`, 8), { status: `error` })] })).toEqual([]);
    // A later attempt, filed away, and one under the spelling ids had before they were shortened.
    expect(runsOf(failed, { archivedIds: [fixAttemptId(ciFixConversationId(`web`, 8), 2)] })).toEqual([]);
    expect(runsOf(failed, { archivedIds: [legacyCiFixConversationId(`web`, 7)] })).toEqual([]);
    // Another run's agent says nothing of this branch.
    expect(runsOf(failed, { roster: [agentCard(ciFixConversationId(`web`, 9))] })).toEqual([8]);
});

test("a branch with a fix still going from an older run gives none; once that fix ended, its newest failure is a candidate", () => {
    const runs = [onBranch(7, { sha: `kit1` }), onBranch(8, { sha: `kit2` })];
    const older = ciFixConversationId(`web`, 7);
    expect(runsOf(runs, { roster: [agentCard(older)] })).toEqual([]);
    expect(runsOf(runs, { roster: [agentCard(older, { status: `ready` })] })).toEqual([]);
    expect(runsOf(runs, { roster: [agentCard(older, { status: `error` })] })).toEqual([8]);
});

test("a newer commit that passed clears the branch", () => {
    expect(runsOf([onBranch(7, { sha: `kit1` }), onBranch(8, { sha: `kit2`, status: `success` })])).toEqual([]);
    // A pass of another workflow on the failing commit itself clears nothing.
    expect(runsOf([onBranch(7, { workflow: `CI` }), onBranch(8, { workflow: `Lint`, status: `success` })])).toEqual([7]);
});

test("a newer commit still running holds the branch back until its runs say whether the failure stands", () => {
    expect(runsOf([onBranch(7, { sha: `kit1` }), onBranch(8, { sha: `kit2`, status: `running` })])).toEqual([]);
    expect(runsOf([onBranch(7, { sha: `kit1` }), onBranch(8, { sha: `kit2`, status: `queued` })])).toEqual([]);
    // Another workflow of the failing commit still running holds nothing back: the failure stands whatever it says.
    expect(runsOf([onBranch(7, { workflow: `CI` }), onBranch(8, { workflow: `E2E`, status: `running` })])).toEqual([7]);
});

test("a run already read as the runner's is passed over for the commit's next failure, and alone leaves no candidate", () => {
    const failed = [onBranch(7, { workflow: `CI` }), onBranch(8, { workflow: `E2E` })];
    expect(runsOf(failed, { notCode: (run) => run.runId === 8 })).toEqual([7]);
    expect(runsOf(failed, { notCode: () => true })).toEqual([]);
});

// (2026-12-22) An agent pushes its fix, so one that did not work is a new commit with a failure nobody was put on: what
// ends the chain is the branch's own count.
test("a branch that failed on three commits in a row with an agent on each is the reader's, until it passes", () => {
    const runs = [1, 2, 3, 4].map((n) => onBranch(n, { sha: `kit${n}` }));
    const ended = [1, 2, 3].map((n) => agentCard(ciFixConversationId(`web`, n), { status: `idle` }));
    expect(ended).toHaveLength(TRIES_IN_A_ROW);
    // Two tried, one of them filed away since: the third is a candidate, told which came before it.
    const [third] = candidatesOf(runs.slice(0, 3), { roster: ended.slice(1, 2), archivedIds: [ciFixConversationId(`web`, 1)] });
    expect(third?.run.runId).toBe(3);
    expect(third?.earlier.toSorted()).toEqual([1, 2].map((n) => ciFixConversationId(`web`, n)));
    expect(runsOf(runs, { roster: ended })).toEqual([]);
    // Two workflows failing on one commit are one try, whoever was put on both.
    const twice = [onBranch(1, { sha: `kit1` }), onBranch(2, { sha: `kit1`, workflow: `E2E` }), onBranch(3, { sha: `kit3` }), onBranch(4, { sha: `kit4` })];
    expect(runsOf(twice, { roster: ended })).toEqual([4]);
    // A pass in between starts the count again, and another branch's tries are its own.
    expect(runsOf([...runs.slice(0, 2), onBranch(3, { sha: `kit3`, status: `success` }), onBranch(4, { sha: `kit4` })], { roster: ended })).toEqual([4]);
    expect(runsOf([...runs.slice(0, 3).map((run) => ({ ...run, branch: `other` })), onBranch(4, { sha: `kit4` })], { roster: ended })).toEqual([4]);
});
