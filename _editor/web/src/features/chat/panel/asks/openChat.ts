import { agentTabOf } from "../../../../models/conversations/panel/useChat-reveal";
import { summonChat } from "../../../../models/conversations/run/summon";
import { useAgents } from "../../../../models/fleet/useAgents";
import { agentSeed, revealConversation } from "../../../../models/fleet/useAgents-actions";

/** Brings up the chat an ask is answered in, where that is not this one. */
export const openChatOf = (conversationId: string): void => {
    const agent = useAgents().agentById(conversationId);
    if (agent !== undefined) {
        summonChat({ kind: `reveal`, verb: `focus`, entries: [agentTabOf(agentSeed(agent))], focus: agent.id, caret: false });
        revealConversation({ conversationId: agent.id });
    }
};
