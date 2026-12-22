import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";

/** Whether a conversation has work in flight: a turn, or an armed watch it is waiting on. */
export const conversationBusy = (conversations: Pick<ConversationActors, "turnInFlight" | "state">, conversationId: string): boolean =>
    conversations.turnInFlight(conversationId) || (conversations.state(conversationId)?.watches.length ?? 0) > 0;
