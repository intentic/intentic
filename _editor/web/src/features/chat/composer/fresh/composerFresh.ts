import { useNow } from "@intentic/ui/async";
import { computed, type Ref } from "vue";
import type { ConversationView } from "../../../../models/conversations/panel/useChat-view";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { freshPaysNow } from "../../../../models/fleet/promptCache";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";

// STARTING A CONVERSATION FRESH FROM ITS NEXT MESSAGE (agent.run `startFresh`): the chat, its card and its branch stay,
// and the model opens on the latest messages instead of re-reading everything it has done since. People did this by hand,
// opening a second chat "as a follow-up to" the first, 74 times in 45 days here, 39 of them within the hour, and the work
// was then split over two cards. So the composer offers it as a switch, only where it pays (`freshPays`): off for words
// of the reader's own, on for a Left open item carried on (leftOpen/carryOn.ts).

/**
 * Whether a message to this conversation may be offered a fresh session: one that pays now, and no held turn asking
 * already how the conversation goes on (carry, trim or summary), which is the same question.
 */
export const freshOffered = (
    conversation: Pick<Conversation, "pickUp">,
    card: Pick<FleetAgent, "status" | "attention" | "freshPays" | "promptCache" | "updatedAt"> | undefined,
    now: number,
): boolean => conversation.pickUp.value?.held?.handoff === undefined && freshPaysNow(card, now);

// What the pane's own view says of its composer (useChat-view.ts).
type ComposerView = Pick<ConversationView, "conversation" | "draft" | "staged" | "streaming" | "editing">;

/**
 * One pane's switch. `claimed` is whether something else already settles what Send does, beside the turn running and the
 * armed edit the view tells of: a workflow or a loop, a composer with no such choices.
 */
export const useComposerFresh = (view: ComposerView, card: Readonly<Ref<FleetAgent | undefined>>, claimed: () => boolean) => {
    const { conversation, draft, staged, streaming, editing } = view;
    // Only a cache still warm is waited on, and it goes cold on the clock alone.
    const now = useNow(() => card.value?.freshPays === `cold`, 30_000);
    const on = computed(() => conversation.value.startFresh.value);
    // A command is the harness's, not a message to start over with.
    const words = computed(() => staged.value && !draft.value.trimStart().startsWith(`/`));
    const settled = computed(() => streaming.value || editing.value !== undefined || claimed());
    return {
        on,
        // Switched on, it stays on the row whatever changes around it: it is what the next Send will do.
        shown: computed(() => on.value || (words.value && !settled.value && freshOffered(conversation.value, card.value, now.value))),
        // What the fresh session leaves behind, for a developer.
        tokens: computed(() => card.value?.contextTokens),
        toggle: (): void => {
            conversation.value.startFresh.value = !on.value;
        },
    };
};

export type ComposerFresh = ReturnType<typeof useComposerFresh>;
