import { agentChangesKey, fetchAgentChanges } from "../../../features/agents/review/useAgentChanges";
import { agentTranscriptQuery } from "../../../models/conversations/transcript/agentTranscript";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { isSealed } from "../../../models/agent-status/sealView";
import type { WarmBand, WarmTask } from "../warmPlan";
import { warmQuery } from "../warmQuery";

// What the background loader (agentsWarm.ts) reads ahead for one board card.

// A card sealed from the reader has no words to warm, and one working in the shared tree has no branch to diff: the daemon
// refuses either, and a refused read pauses the whole loader.
export const cardWishes = (agent: FleetAgent, focused: boolean): readonly WarmTask[] => {
    const band: WarmBand = focused ? `now` : `near`;
    const transcript = isSealed(agent) ? [] : [warmQuery(`agent:${agent.id}:transcript`, band, agentTranscriptQuery(agent.id))];
    const changes =
        agent.branch === undefined
            ? []
            : [warmQuery(`agent:${agent.id}:changes`, band, { queryKey: agentChangesKey(agent.id), queryFn: () => fetchAgentChanges(agent.id) })];
    return [...transcript, ...changes];
};
