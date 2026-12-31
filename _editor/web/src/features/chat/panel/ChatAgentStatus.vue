<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { usePaneView } from "../../../models/conversations/panel/useChat-view";
import ChatDockLine from "../dock/ChatDockLine.vue";
import ChatDockList from "../dock/ChatDockList.vue";

// What the runtime's own extensions show while the turn runs (sandbox-contract events/agent-ui.ts): the first of them
// on a quiet line of the dock, under the extensions glyph so it never reads as the agent's own words, the rest behind its count. Live
// state only: the entries go when the turn settles (TurnClient.agentStatus), and a notice an extension said lands in
// the transcript instead.

const t = useT();
const { conversation } = usePaneView();

const entries = computed(() => [...conversation.value.turn.agentStatus.value.entries()].map(([key, entry]) => ({ key, ...entry })));
const first = computed(() => entries.value[0]);
</script>

<template>
    <ChatDockLine
        v-if="first !== undefined"
        seat="status"
        :about="entries.map(({ key }) => key)"
        icon="extensions"
        tone="quiet"
        :title="first.source ?? t(`chat.chatAgentStatus.label`)"
        :label="t(`chat.chatAgentStatus.label`)"
        :count="entries.length"
        role="status"
        data-agent-status
    >
        <!-- A widget is several lines; past four it is a panel this line is not, and the whole of it is a hover away. -->
        <template #detail><p class="line-clamp-4 whitespace-pre-wrap" v-tooltip.top.overflow="first.text">{{ first.text }}</p></template>
        <template v-if="entries.length > 1" #tail>
            <ChatDockList :count="`+${entries.length - 1}`" :header="t(`chat.chatAgentStatus.label`)">
                <ul class="max-h-[50dvh] overflow-y-auto overscroll-contain px-(--chat-card-inset) pb-2">
                    <li v-for="entry in entries" :key="entry.key" class="py-1.5">
                        <p v-if="entry.source" class="text-xs text-content">{{ entry.source }}</p>
                        <p class="whitespace-pre-wrap text-muted">{{ entry.text }}</p>
                    </li>
                </ul>
            </ChatDockList>
        </template>
    </ChatDockLine>
</template>
