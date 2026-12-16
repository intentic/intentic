import { computed, watchEffect, type Ref } from "vue";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { conversations } from "../../../models/conversations/tabs/useChat-tabs";
import { useAgents } from "../../../models/fleet/useAgents";
import { registry } from "../../../models/fleet/useAgents-registry";
import { otherBoxes } from "../../../models/sandbox/live/fleetAcross";

// Prefer the daemon's card to the board's provisional one. A chat placed elsewhere reads only its own box.
const cards = computed(() => new Map(registry.value.map((agent) => [agent.id, agent])));
export const rosterCard = (chat: Conversation) => {
    const box = chat.box.value;
    const id = chat.conversationId;
    return box === undefined
        ? (cards.value.get(id) ?? useAgents().agentById(id))
        : otherBoxes.value.find((entry) => entry.sandbox.id === box)?.agents.find((agent) => agent.id === id);
};

// Every window has its own open tabs, including ones no pane draws. A local press can already have a newer answer
// than the roster. A refresh with the same revision is no change, even if it reconstructed the entire card.
export const startChatQueues = (open: Readonly<Ref<readonly Conversation[]>> = conversations): void => {
    watchEffect(() => {
        for (const chat of open.value) {
            const heard = rosterCard(chat)?.queue;
            if (heard !== undefined && heard.revision > (chat.queue.value?.revision ?? -1)) {
                chat.queue.value = heard;
            }
        }
    });
};
