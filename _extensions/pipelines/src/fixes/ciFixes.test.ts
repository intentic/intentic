import { ciFixConversationId, fixAttemptId, legacyCiFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { branchKey } from "../ciStreaks";
import { agentCard, pipelineRun } from "../testing";
import { branchFixes, fixesByRun } from "./ciFixes";

const fixAgent = (run: PipelineRun, over: Partial<AgentSummary> = {}): AgentSummary => agentCard(ciFixConversationId(run.repo, run.runId), over);
const older = pipelineRun({ runId: 41 });
const newer = pipelineRun({ runId: 43 });

it("joins a run to the latest attempt derived from it, and to nobody else's conversation", () => {
    const first = fixAgent(older, { status: "stopped" });
    const second = agentCard(fixAttemptId(first.id, 2));
    const elsewhere = pipelineRun({ runId: 41, repo: "api" });
    expect(fixesByRun([older, newer, elsewhere], [second, first, agentCard("swift-otter-k9m2")])).toEqual(new Map([[older, second]]));
});

// Fix agents started before the ids were shortened (2026-11-12): the board found none of them afterwards and offered Fix
// with agent beside a failure two agents had already worked.
it("still finds the latest attempt at a run fixed before the ids were shortened", () => {
    const failed = pipelineRun({ runId: 43_301_660_752 });
    const legacy = legacyCiFixConversationId(failed.repo, failed.runId);
    const second = agentCard(`${legacy}-attempt2`);
    expect(fixesByRun([failed], [agentCard(legacy, { status: "landed" }), second]).get(failed)).toBe(second);
});

// What keeps the board from starting a second agent on one breakage: the newest failed row has no fix of its own.
it("speaks for a branch with its newest run's ongoing fix, and with none once that fix is over", () => {
    const branch = (agents: AgentSummary[]) => branchFixes(fixesByRun([older, newer], agents)).get(branchKey(newer))?.run;
    expect(branch([fixAgent(older)])).toBe(older);
    expect(branch([fixAgent(older), fixAgent(newer)])).toBe(newer);
    expect((["landed", "error", "idle"] as const).map((status) => branch([fixAgent(older, { status })]))).toEqual([undefined, undefined, undefined]);
});
