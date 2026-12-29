<script setup lang="ts">
import { computed, watch } from "vue";
import { track } from "../../../../app/analytics";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import type { FootPart } from "../../../../models/conversations/session/waiting/chatFoot";
import ChatHeldBooking from "./ChatHeldBooking.vue";
import ChatHeldMessages from "./ChatHeldMessages.vue";
import ChatSendingWords from "./ChatSendingWords.vue";
import ChatUnsentWords from "./ChatUnsentWords.vue";
import { useHeldQueue } from "./heldQueue";

/* A person's words no turn shows yet, drawn where the reader looks for a message they just sent: at the foot of the transcript, as their own prompts. The one list of them, in the one order chatFoot.ts gives them; a kind of its own beside this one could only stand above all of another or below it, which is how a booked message came to stand on top of one going out. */

const props = defineProps<{
    // The quick bar's composer, with no transcript above it: only what a press there can act on, each message on one line.
    compact?: boolean;
    // The held turn's own time is on the card over the box, which re-times it (heldTurnTime.ts), so it has no line here.
    appointed?: boolean;
}>();

const { conversation, foot } = usePaneView();
const { held, reason, code } = useHeldQueue();

const drawn = (part: FootPart): boolean => {
    if (part.kind === `booked`) {
        return !(props.appointed && part.group.continues);
    }
    return part.kind === `held` || !props.compact;
};
const parts = computed(() => foot.value.filter(drawn));

// Once per refused turn this pane sees happen: fires when `held` turns true with a refusal reason, not for a chat opened
// on one already held. The code is the daemon's error code (agent-domain-refused, etc.); `via` tells it from a refusal at the door (TurnClient.turnedAway), which hands the words back instead and shares the event name.
watch(held, (isHeld) => {
    if (isHeld && reason.value === `refused`) {
        track(`turn_refused`, { via: `held`, code: code.value, agent: conversation.value.selection.provider.value });
    }
});
</script>

<template>
    <!-- Over a composer (the quick bar) it is a card of its own, since whatever page it floats on shows through a bare row. -->
    <div v-if="parts.length > 0" class="flex flex-col gap-2" :class="compact ? `rounded-xl bg-card shadow-sm px-3 py-2` : `chat-line-opens items-end pt-1`">
        <!-- Each stands in a column as wide as its widest message, so its line breaks where the messages' own edge is and keeps
             to their right edge (ChatHeldStatus). Over the quick bar's composer the card is the column. A send fades in only
             once it has taken a moment (chat-sending), so one that lands at once never flickers. -->
        <div
            v-for="part in parts"
            :key="part.key"
            class="flex flex-col gap-2"
            :class="{ 'max-w-[85%] items-end': !compact, 'chat-sending': part.kind === `sending` && !part.words.stood }"
        >
            <ChatHeldMessages v-if="part.kind === `held`" :messages="part.messages" :compact="compact" />
            <ChatHeldBooking v-else-if="part.kind === `booked`" :group="part.group" :compact="compact" />
            <ChatSendingWords v-else-if="part.kind === `sending`" :words="part.words" />
            <ChatUnsentWords v-else :entry="part.entry" />
        </div>
    </div>
</template>
