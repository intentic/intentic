import { ciFixConversationId, fixAttemptId, legacyCiFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { agentCard, pipelineRun } from "../../testing.js";
import { type BranchPicture, branchCandidates } from "./branch-fixer.js";
import type { CiProject } from "../repair.js";

/* Which failing branches a fix agent may start on without a press (2026-12-21): the ones the Inbox would call nobody's,
   one candidate a branch, and never a main line, a release, a fork's commit, or a branch somebody was already put on. */

const WEB: CiProject = { repo: `web`, host: `github`, project: `acme/shop-web`, branches: [`main`], named: true, concluded: [] };

// A run of the `bump/kit` branch unless it says otherwise, on the commit `kit1`.
const onBranch = (runId: number, over: Partial<PipelineRun> = {}): PipelineRun => pipelineRun({ runId, branch: `bump/kit`, sha: `kit1`, workflow: `CI`, ...over });

const candidatesOf = (runs: readonly PipelineRun[], over: Partial<BranchPicture> = {}) =>
    branchCandidates({ runs, lines: [WEB], roster: [], archivedIds: [], ...over });

test("a failed run on a branch nobody is on is a candidate, named as the press would name its agent", () => {
    const failed = onBranch(7, { createdAt: 7_000 });
    expect(candidatesOf([failed])).toEqual([{ id: ciFixConversationId(`web`, 7), since: 7_000, project: WEB, run: failed, earlier: [] }]);
});

// Two workflows failing on one head commit, and a fix agent on run 7 as the roster has it.
const TWO = [onBranch(7), onBranch(8, { workflow: `E2E` })];
const on = (runId: number, status: AgentSummary["status"]): Partial<BranchPicture> => ({
    roster: [agentCard(ciFixConversationId(`web`, runId), { status })],
});
// An agent that pushes its fix makes a new commit with a failure nobody was put on: the branch's own count ends the chain.
const pushed = (count: number, over: Record<number, Partial<PipelineRun>> = {}): PipelineRun[] =>
    Array.from({ length: count }, (_, index) => onBranch(index + 1, { sha: `kit${index + 1}`, ...over[index + 1] }));
const triedThree: Partial<BranchPicture> = { roster: [1, 2, 3].map((n) => agentCard(ciFixConversationId(`web`, n), { status: `idle` })) };

it.each<[string, PipelineRun[], Partial<BranchPicture>, number[]]>([
    [`main's failure is main's own fix agent's`, [onBranch(7, { branch: `main` })], {}, []],
    [`a repository no longer mapped is nobody's`, [onBranch(7, { repo: `gone` })], {}, []],
    [
        `a fork's commit waits for a person's press, holding no other branch back`,
        [onBranch(7, { fork: true }), onBranch(8, { branch: `feature`, sha: `f1` })],
        {},
        [8],
    ],
    [`a release tag is no branch`, [onBranch(7, { branch: `v1.4.0` })], {}, []],
    [`two failures of one commit give one candidate, the newest`, TWO, {}, [8]],
    [`a branch with an agent on its older failure has one`, TWO, on(7, `running`), []],
    [`an attempt that ended without a fix leaves the failure to the reader`, TWO, on(8, `error`), []],
    [`so does a later attempt, filed away`, TWO, { archivedIds: [fixAttemptId(ciFixConversationId(`web`, 8), 2)] }, []],
    [`and one under the spelling ids had before`, TWO, { archivedIds: [legacyCiFixConversationId(`web`, 7)] }, []],
    [`another run's agent says nothing of this branch`, TWO, on(9, `running`), [8]],
    [`a fix still going from an older commit holds its branch`, pushed(2), on(1, `running`), []],
    [`so does one waiting to be landed`, pushed(2), on(1, `ready`), []],
    [`one that ended frees it`, pushed(2), on(1, `error`), [2]],
    [`a newer commit that passed clears the branch`, pushed(2, { 2: { status: `success` } }), {}, []],
    [`a pass of another workflow on the failing commit clears nothing`, [onBranch(7), onBranch(8, { workflow: `Lint`, status: `success` })], {}, [7]],
    [`a newer commit still running holds the branch back`, pushed(2, { 2: { status: `running` } }), {}, []],
    [`another workflow of the failing commit still running does not`, [onBranch(7), onBranch(8, { workflow: `E2E`, status: `running` })], {}, [7]],
    [`a run the runner failed is passed over for the commit's next failure`, TWO, { notCode: (run) => run.runId === 8 }, [7]],
    [`three commits in a row with an agent on each are the reader's`, pushed(4), triedThree, []],
    [`two workflows failing on one commit are one try`, pushed(4, { 2: { sha: `kit1`, workflow: `E2E` } }), triedThree, [4]],
    [`a pass in between starts the count again`, pushed(4, { 3: { status: `success` } }), triedThree, [4]],
    [`another branch's tries are its own`, pushed(4, { 1: { branch: `other` }, 2: { branch: `other` }, 3: { branch: `other` } }), triedThree, [4]],
])(`%s`, (_, runs, over, expected) => {
    expect(candidatesOf(runs, over).map((candidate) => candidate.run.runId)).toEqual(expected);
});

test("a candidate names the agents its branch had since it last passed, filed away or not", () => {
    const [third] = candidatesOf(pushed(3), { ...on(2, `idle`), archivedIds: [ciFixConversationId(`web`, 1)] });
    expect(third?.earlier.toSorted()).toEqual([1, 2].map((n) => ciFixConversationId(`web`, n)));
});
