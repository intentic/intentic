import { computed, type Ref, watch } from "vue";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { conversations } from "../../../models/conversations/tabs/useChat-tabs";
import { archived, registry } from "../../../models/fleet/useAgents-registry";
import { otherBoxes } from "../../../models/sandbox/live/fleetAcross";

// The sandbox's own card for a chat, live or archived, and none for one it has not filed: the board draws a card for an
// unsent draft too, and read as the sandbox's, a new chat counted as sent from its first typed word (its place and its
// start locked). A chat placed elsewhere reads only its own box.
const cards = computed(() => new Map(registry.value.map((agent) => [agent.id, agent])));
const away = computed(() => new Map(archived.value.map((agent) => [agent.id, agent])));
export const rosterCard = (chat: Conversation) => {
    const box = chat.box.value;
    const id = chat.conversationId;
    return box === undefined
        ? (cards.value.get(id) ?? away.value.get(id))
        : otherBoxes.value.find((entry) => entry.sandbox.id === box)?.agents.find((agent) => agent.id === id);
};

// Whether this window already draws the run a card names; a card from a sandbox that names none, any run at all.
const followed = ({ turn }: Conversation, run: string | undefined): boolean =>
    run === undefined ? turn.streaming.value : turn.liveRun.value === run;

// Every window has its own open tabs, including ones no pane draws. A local press can already have a newer answer
// than the roster. A refresh with the same revision is no change, even if it reconstructed the entire card.
// Only what the cards say wakes it, never what hearing one writes: woken by that, a chat whose conversation went with its
// one message (TakeBack.unopened) heard the old conversation's queue again from a card not yet gone.
export const startChatQueues = (open: Readonly<Ref<readonly Conversation[]>> = conversations): void => {
    watch(
        () => open.value.map((chat) => ({ chat, card: rosterCard(chat) })),
        (seen) => {
            for (const { chat, card } of seen) {
                const heard = card?.queue;
                if (heard !== undefined && heard.revision > (chat.queue.value?.revision ?? -1)) {
                    chat.turn.hearQueue(heard, card?.status === `running` && !followed(chat, card.run));
                }
            }
        },
        { immediate: true },
    );
};
