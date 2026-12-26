import { endingHeard } from "@intentic/sandbox-contract/models/board/endings";
import type { Reader } from "@intentic/sandbox-contract/schemas/agent-people";
import { laneOf } from "../agent-status/agentStatus-lanes";
import type { FleetAgent } from "./useAgents-fleet";

/**
 * Whether this agent's last ending is news to the reader that they have not opened, which every sound, mark and list of
 * such endings asks here: what the sandbox says on its card (sandbox-contract schemas/agent-news.ts), less one opened in
 * this window a moment ago, which the next roster will say too. `hears`: whether a conversation is on this board.
 */
export const endingNews = (agent: FleetAgent, reader: Reader, hears: (id: string) => boolean): boolean => {
    if (!agent.unread || laneOf(agent) !== `finished`) {
        return false;
    }
    // compat(daemon<1.476.0): a sandbox older than the news on its cards leaves whose ending it is to this window
    return agent.hears === undefined ? endingHeard(agent, reader, hears) : agent.news?.kind === `finished`;
};
