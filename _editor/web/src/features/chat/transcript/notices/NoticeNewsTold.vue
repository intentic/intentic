<script setup lang="ts">
import type { TranscriptChildNews } from "@intentic/sandbox-contract/events/transcript";
import { Button } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { useAgents } from "../../../../models/fleet/useAgents";

/* What the agent was actually told about one subagent, opened from its name in a block of news (NoticeNews.vue): the
   sandbox's sentence word for word, and the subagent's own chat one press on, where it is still on the board. */

const { news } = defineProps<{
    news: TranscriptChildNews;
}>();

const t = useT();
const { agentById, open } = useAgents();

const openSender = (): void => {
    const card = agentById(news.from);
    if (card !== undefined) {
        open(card, `peek`);
    }
};
</script>

<template>
    <div class="flex flex-col gap-1">
        <span class="text-2xs text-subtle">{{ t(`chat.noticeNews.told`) }}</span>
        <pre class="chat-inset max-h-48 overflow-auto rounded-md px-2.5 py-1.5 text-2xs leading-relaxed whitespace-pre-wrap select-text">{{ news.sent }}</pre>
        <div v-if="agentById(news.from)" class="-ml-2 flex">
            <!-- `:label`, never words in the default slot beside `#icon` (NoticeArrival.vue says why). -->
            <Button size="small" tier="quiet" :label="t(`chat.noticeCard.openChat`)" @click="openSender">
                <template #icon><Icon name="arrow-up-right" /></template>
            </Button>
        </div>
    </div>
</template>
