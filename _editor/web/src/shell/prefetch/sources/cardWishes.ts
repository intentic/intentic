import type { AgentChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { agentHistoryQuery } from "../../../features/agents/fleet/useAgentHistory";
import { agentChangesKey, fetchAgentChanges } from "../../../features/agents/review/useAgentChanges";
import { queryClient } from "../../../lib/queryPersistence";
import { agentTranscriptQuery } from "../../../models/conversations/transcript/agentTranscript";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { isSealed } from "../../../models/agent-status/sealView";
import type { WarmBand, WarmTask } from "../warmPlan";
import { warmQuery } from "../warmQuery";

// What the background loader (agentsWarm.ts) reads ahead for one board card.
//
// ITS REVIEW ONLY WHILE ITS CHAT IS THE ONE OPEN (2026-12-29). A review is worked out per ask, a diff of the agent's branch
// against the main line, and every turn that settles makes it stale: warmed for all forty cards of a busy board, the daemon
// diffed branches all day for reviews nobody opened.

// A review whose every file is committed already draws nothing of its own: the panel shows where that work went, and holds
// the reader on it until it is read. Known only once the review is in hand, so it is asked the beat after.
const showsHistory = (agentId: string): boolean => {
    const held = queryClient.getQueryData<AgentChanges>(agentChangesKey(agentId));
    return held !== undefined && held.absorbed > 0 && held.repos.length === 0;
};

// A card sealed from the reader has no words to warm, and one working in the shared tree has no branch to diff: the daemon
// refuses either, and a refused read pauses the whole loader.
export const cardWishes = (agent: FleetAgent, focused: boolean): readonly WarmTask[] => {
    const band: WarmBand = focused ? `now` : `near`;
    const transcript = isSealed(agent) ? [] : [warmQuery(`agent:${agent.id}:transcript`, band, agentTranscriptQuery(agent.id))];
    const changes =
        agent.branch === undefined || !focused
            ? []
            : [warmQuery(`agent:${agent.id}:changes`, band, { queryKey: agentChangesKey(agent.id), queryFn: () => fetchAgentChanges(agent.id) })];
    const history = changes.length > 0 && showsHistory(agent.id) ? [warmQuery(`agent:${agent.id}:history`, band, agentHistoryQuery(agent.id))] : [];
    return [...transcript, ...changes, ...history];
};
