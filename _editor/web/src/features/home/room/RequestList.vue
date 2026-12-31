<!-- WHAT THE PERSON ASKED THEIR ASSISTANT FOR, a sheet each, the newest against the text area they ask in. It stands where the
     messages would in the assistant's chat; the chat itself, every message and step of it, is one press away
     (lib/routes/homeTalk.ts). Laid out from its foot, so it opens on the newest and stays there as sheets grow. -->
<script setup lang="ts">
import { Notice, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { homeTalkQuery } from "../../../lib/routes/homeTalk";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { useLaneCards } from "../../../models/home/requests/laneCards";
import { useHomeRequests } from "../../../models/home/requests/useHomeRequests";
import RequestSheet from "./RequestSheet.vue";

const { conversation } = defineProps<{
    conversation: Conversation;
    /** Why what the assistant did itself has not reached the workspace yet. */
    held: string | undefined;
}>();

const t = useT();
const route = useRoute();
const { shown, more, lanes } = useHomeRequests(() => conversation);
const cardOf = useLaneCards(lanes);
const empty = computed(() => shown.value.length === 0);
const loading = computed(() => conversation.transcript.loading.value);
</script>

<template>
    <div class="flex min-h-0 flex-auto flex-col-reverse overflow-y-auto overscroll-contain md:[scrollbar-gutter:stable_both-edges] max-md:scrollbar-none" :data-home-room="empty && !loading ? `empty` : `asked`">
        <div class="mx-auto flex w-full max-w-[calc(var(--chat-measure,48rem)+3rem)] flex-col gap-3 px-2 pt-6 pb-3">
            <template v-if="!empty">
                <RouterLink
                    v-if="more"
                    :to="{ path: route.path, query: homeTalkQuery() }"
                    :class="ui.chip({ float: true }, `home-earlier self-center`)"
                    >{{ t(`home.room.earlier`) }}</RouterLink
                >
                <TransitionGroup
                    tag="ol"
                    class="flex flex-col gap-3"
                    enter-active-class="transition duration-300 ease-out motion-reduce:transition-none"
                    enter-from-class="translate-y-3 opacity-0"
                    move-class="transition-transform duration-300 ease-out motion-reduce:transition-none"
                >
                    <li v-for="(view, at) in shown" :key="view.request.id">
                        <RequestSheet :view="view" :card-of="cardOf" :newest="at === shown.length - 1" />
                    </li>
                </TransitionGroup>
            </template>
            <!-- What a new sandbox shows first: the AI plan to run on, then tasks to press. Nothing at all once there is neither. -->
            <div v-else-if="!loading" class="flex flex-col rounded-2xl bg-card p-5 shadow-(--wallpaper-card-drop) empty:hidden"><slot name="empty" /></div>
            <Notice v-if="held !== undefined" tone="info" size="sm" role="status">{{ held }}</Notice>
            <slot name="last" />
        </div>
    </div>
</template>
