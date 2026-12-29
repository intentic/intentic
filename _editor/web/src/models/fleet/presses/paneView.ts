import type { ComputedRef } from "vue";
import { conversationView } from "../../conversations/panel/useChat-view";
import type { Conversation } from "../../conversations/session/conversation";
import { stopAgent } from "../agentActions";
import { useAgents } from "../useAgents";
import { pressAutoApprove } from "./conversationSettings";

/**
 * A chat pane's view of its conversation, joined to the board's card for it: the live turn is drawn from that card
 * (ConversationView.ending, turnLive), a turn only the card says runs is stopped as the board stops it, by the run the
 * card shows, and a pick of whether it asks is the card's own mark. So the chat and the board agree.
 */
export const boardPaneView = (conversation: ComputedRef<Conversation>) =>
    conversationView(
        conversation,
        (id) => useAgents().agentById(id),
        (stopped) => stopAgent(stopped.conversationId, stopped.box.value),
        (id, on) => pressAutoApprove(useAgents().setAutoApprove, [id], on),
    );
