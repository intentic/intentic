<!-- One thing the person asked for: their words, the work under way on it, and what the assistant last said of it. Finished and no
     longer the newest, it is down to the words and how it ended. -->
<script setup lang="ts">
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { formatClock, formatWhen } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { homeTalkQuery } from "../../../lib/routes/homeTalk";
import { usePaneView } from "../../../models/conversations/panel/useChat-view";
import type { HomeLane } from "../../../models/home/requests/homeLanes";
import type { RequestView } from "../../../models/home/requests/useHomeRequests";
import { plainLine } from "../../../models/contacts/rich/messageMarkdown";
import ChatTurnStatus from "../../chat/transcript/ChatTurnStatus.vue";
import LaneReceipt from "./LaneReceipt.vue";
import LaneRow from "./LaneRow.vue";
import RequestReply from "./RequestReply.vue";

const { view, cardOf, newest } = defineProps<{
    view: RequestView;
    cardOf: (lane: HomeLane) => Pick<AgentSummary, `activity` | `startedAt`> | undefined;
    newest: boolean;
}>();

const t = useT();
const route = useRoute();
const { streaming } = usePaneView();
const whole = computed(() => view.open || newest);
const working = computed(() => view.live && streaming.value);
const words = computed(() => (view.request.words === `` ? t(`home.room.filesOnly`, { count: view.request.files }, view.request.files) : view.request.words));
// Today's by the clock alone, as the chat stamps them.
const when = (at: number): string => (new Date(at).toDateString() === new Date().toDateString() ? formatClock(at) : formatWhen(at));
const talk = computed(() => ({ path: route.path, query: homeTalkQuery() }));
</script>

<template>
    <article
        class="@container flex flex-col rounded-2xl bg-card px-5 shadow-(--wallpaper-card-drop) max-md:px-4"
        :class="whole ? 'gap-3 py-4' : 'gap-1.5 py-3'"
        :data-request="view.open ? `open` : `finished`"
    >
        <header class="flex items-baseline gap-4">
            <RouterLink
                :to="talk"
                class="min-w-0 flex-1 rounded-sm text-content transition-colors hover:text-link"
                :class="whole ? 'line-clamp-4 text-sm leading-snug font-medium' : 'truncate text-xs'"
                >{{ words }}</RouterLink
            >
            <time v-if="view.request.at !== undefined" class="shrink-0 text-2xs text-subtle tabular-nums">{{ when(view.request.at) }}</time>
        </header>
        <template v-if="whole">
            <ol v-if="view.lanes.length > 0" class="-mx-2 grid grid-cols-[auto_fit-content(45%)_minmax(0,1fr)_auto] gap-x-2.5">
                <LaneRow v-for="lane in view.lanes" :key="lane.id" :lane="lane" :card="cardOf(lane)" />
            </ol>
            <!-- The newest is the answer they are waiting for, so it is here whole; an older one still under way says only its last lines. -->
            <RequestReply v-if="view.request.reply !== undefined" :words="view.request.reply" :live="working" :class="{ 'line-clamp-3': !newest }" />
            <ChatTurnStatus v-if="working" />
        </template>
        <div v-else-if="view.lanes.length > 0 || view.request.reply !== undefined" class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-muted">
            <LaneReceipt v-for="lane in view.lanes" :key="lane.id" :lane="lane" />
            <p v-if="view.lanes.length === 0 && view.request.reply !== undefined" class="line-clamp-1">{{ plainLine(view.request.reply) }}</p>
        </div>
    </article>
</template>
