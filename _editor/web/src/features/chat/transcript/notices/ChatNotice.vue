<script setup lang="ts">
import { computed } from "vue";
import type { ChatIncident } from "../../../../models/conversations/transcript/chatIncidents";
import type { NoticeTier } from "../../../../models/conversations/transcript/noticeLayout";
import type { BandTime } from "../../../../models/conversations/transcript/rowTimes";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import ChatJobRow from "../ChatJobRow.vue";
import { jobOfRow, newsOnRow } from "../jobPhase";
import { isFreshStart, noticeShape } from "./noticeLook";
import NoticeArrival from "./NoticeArrival.vue";
import NoticeFreshStart from "./NoticeFreshStart.vue";
import NoticeNews from "./NoticeNews.vue";
import NoticeRow from "./NoticeRow.vue";
import NoticeStrip from "./NoticeStrip.vue";

/* A NOTICE ROW as the kind of thing it is, on the chat and on a published page alike. What only a live chat draws in its
   place (an ask still standing, a turn held for memory) is the live row's to say first (ChatMessageView.vue). */

const { message, tier, arrivals, incident, band } = defineProps<{
    message: ChatMessage;
    // How the column lays it out (noticeLayout.ts); a row drawn outside a layout is a plain line.
    tier?: NoticeTier | undefined;
    // The rows drawn as one here (noticeLayout.ts ArrivalGroup): the reports, or news about subagents, that arrived back to
    // back with this one, or what was said of the background job this row is about.
    arrivals?: readonly ChatMessage[] | undefined;
    // The refusal incident this row stands for, the rows before it folded away (chatIncidents.ts).
    incident?: ChatIncident | undefined;
    // What a job's band says of when it was (useStepGroups).
    band?: BandTime | undefined;
}>();
// What a fresh start hands the reader of its notes, beside its label.
defineSlots<{ context?: () => unknown }>();

const job = computed(() => jobOfRow(message));
const shape = computed(() => noticeShape(message, tier));
const rows = computed(() => arrivals ?? [message]);
</script>

<template>
    <!-- A background job: its own row, since what matters about it (running, done, failed) is still changing. What the
         sandbox told the agent about it while it ran opens under it. -->
    <ChatJobRow v-if="job" :job="job" :news="newsOnRow(message, arrivals)" :time="band" />
    <!-- Where a home's memory starts over: a divider across the column, not a line down its edge. -->
    <NoticeFreshStart v-else-if="isFreshStart(message)" :message="message">
        <slot name="context" />
    </NoticeFreshStart>
    <!-- What the sandbox told the agent about its subagents: a framed event on the owner's edge, one for news back to back. -->
    <NoticeNews v-else-if="shape === `news`" :rows="rows" />
    <!-- What arrived for the agent, signed by its sender: one card, or one for a fleet that reported back to back. -->
    <NoticeArrival v-else-if="shape === `arrival`" :rows="rows" />
    <!-- The failure the turn ended on, with its fix. -->
    <NoticeStrip v-else-if="shape === `strip`" :message="message" :incident="incident" />
    <!-- A META ROW: one event in one line, what it keeps opening in place under it. -->
    <NoticeRow v-else-if="message.text !== ``" :message="message" :incident="incident" />
</template>
