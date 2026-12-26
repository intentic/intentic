import { sandboxShallowRef } from "@intentic/extension-api";
import { computed, ref } from "vue";
import type { Conversation } from "../session/conversation";
import { standingOf } from "../tabs/tabFacts";

// THE NEW AGENT THE PHONE BOARD'S LINE HOLDS (features/agents/board/ask/BoardAsk.vue): the conversation its sheet writes
// into, unsent. Its words are read in the line while the board is up, so the fleet draws no draft card for it then
// (useAgents-fleet.ts): the same sentence stood twice on one screen. Left behind on another page, or on another device, it
// is a draft like any other, with its card. One sandbox's, as every conversation is.

const asked = sandboxShallowRef<Conversation | undefined>(() => undefined);

// Whether the line is on screen, its board up on a phone.
const drawn = ref(false);

/**
 * What the line holds and nobody sent yet, words or none; undefined once it went, and before anything was asked. A
 * message waiting for the sandbox to answer (the outbox) went too, as far as its writer is concerned.
 */
export const lineAsk = computed(() => {
    const conversation = asked.value;
    if (conversation === undefined || conversation.registered.value || conversation.turn.outbox.entries.value.length > 0) {
        return undefined;
    }
    return standingOf(conversation) === `draft` ? conversation : undefined;
});

export const holdInLine = (conversation: Conversation): void => {
    asked.value = conversation;
};

export const lineDrawn = (on: boolean): void => {
    drawn.value = on;
};

/** The conversation whose draft card the line stands for. */
export const lineDraftId = computed(() => (drawn.value ? lineAsk.value?.conversationId : undefined));
