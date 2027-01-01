<script setup lang="ts">
import { computed } from "vue";
import type { NoticeTier } from "../../../models/conversations/transcript/noticeLayout";
import { type BandTime, saidAtOf } from "../../../models/conversations/transcript/rowTimes";
import { type ChatMessage, foldsIntoTurn } from "../../../models/conversations/transcript/transcript";
import ChatClock from "./asides/ChatClock.vue";
import { noticeShape } from "./notices/noticeLook";

/* THE BOX OF A ROW WITH NO BUBBLE (the agent's words, a notice, an errand's line), on the chat and on a published page
   alike: what it is to the column's spacing (chat.css), and the clock in the seam above it. */

const { message, streaming, doomed, tier, band, trailer } = defineProps<{
    message: ChatMessage;
    // Still being written.
    streaming?: boolean;
    // It would be discarded by the pending edit: a preview only.
    doomed?: boolean;
    // How the column lays a notice out (noticeLayout.ts).
    tier?: NoticeTier | undefined;
    // What the band over it says of when it was: its own moment, or the next row's (useStepGroups).
    band: BandTime;
    // What else keeps the turn it opens going (promptWords.ts trailerOf).
    trailer?: string | undefined;
}>();

const saidAt = computed(() => saidAtOf(message));
// The rows whose clock stands in the seam above them: all but a notice, whose line ends on its own, and a bubble still
// being written.
const inSeam = computed(() => saidAt.value !== undefined && !streaming && (message.role !== `notice` || message.need !== undefined));
// A one-line row of the meta lane; an arrival's card, news on the owner's edge and a turn's failure strip are drawn on
// their own, which a run of lines does not close up around.
const metaLine = computed(() => message.role === `notice` && message.need === undefined && noticeShape(message, tier) === `line`);
</script>

<template>
    <!-- Blocks within a message share the transcript's own gap (.chat-stack, --chat-gap). -->
    <div
        class="chat-message chat-stack flex flex-col"
        :class="{
            // An errand names its turn as a typed prompt does, off the same edge.
            'chat-prompt': message.role === 'user' && !foldsIntoTurn(message),
            'items-end': message.role === 'user',
            // Laid out however far off, so the page in it is drawn at its size before the reader gets there (chat.css).
            'chat-page-host': message.page !== undefined || message.pageAsk !== undefined,
            'chat-doomed': doomed,
            // A one-line row of the meta lane (a notice, a background job): a run of them closes up into one log (chat.css).
            'chat-message-meta': metaLine,
            'chat-clock-host': inSeam,
            // A bubble opened before anything was written into it holds no row, so the status line under it stands still.
            'empty:hidden': streaming,
        }"
        :data-said="inSeam ? band.id : undefined"
    >
        <!-- When it was said, in the seam above it, to a pointer on it; in the dots of the band standing there, where one does
             (ChatSpineWash), which is the one tellTimes.ts then lights. -->
        <ChatClock v-if="inSeam" :at="saidAt" class="chat-clock-seam" />
        <slot />
        <!-- Trailer belongs to the turn's opener, whatever it turned out to be (an errand, or restored assistant text). -->
        <span v-if="trailer" class="text-2xs text-subtle">{{ trailer }}</span>
    </div>
</template>
