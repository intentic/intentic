<!-- Which of several asks the dock has up, and all of them opened out of its line, each by name and why it is asked, and a press that brings it up. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { PendingAsk } from "../../../../models/conversations/panel/pendingAsks";
import ChatDockList from "../dock/ChatDockList.vue";
import { useAskDock } from "./askDock";
import { askLabel, askSort, askWhy, kindWord } from "./askWords";

const t = useT();
const dock = useAskDock();
const asks = computed(() => dock?.asks.value ?? []);
const at = computed(() => asks.value.findIndex((ask) => ask.key === dock?.selected.value?.key) + 1);
const bring = (ask: PendingAsk, close: () => void): void => {
    dock?.pick(ask.key);
    close();
};
</script>

<template>
    <ChatDockList v-if="asks.length > 1" v-slot="{ close }" :count="`${at}/${asks.length}`" :header="kindWord(`other`, t)">
        <!-- A row's glyph stands on the sheet's own inset, its wash 8px round it. -->
        <ul class="flex max-h-[50dvh] flex-col overflow-y-auto overscroll-contain px-[calc(var(--chat-card-inset)-0.5rem)] pb-2" data-asks-list>
            <li v-for="ask in asks" :key="ask.key">
                <button
                    type="button"
                    class="ui-row-select flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs max-md:py-3"
                    :aria-current="ask.key === dock?.selected.value?.key"
                    :class="{ 'ui-picked': ask.key === dock?.selected.value?.key }"
                    @click="bring(ask, close)"
                >
                    <Icon :name="ask.icon" class="shrink-0 text-xs text-accent" />
                    <span v-if="askSort(ask, t)" class="shrink-0 text-muted">{{ askSort(ask, t) }}</span>
                    <span class="min-w-0 truncate text-content" :class="askWhy(ask) && `max-w-3/5 shrink-0`" v-tooltip.top.overflow="askLabel(ask, t)">{{ askLabel(ask, t) }}</span>
                    <span v-if="askWhy(ask)" class="min-w-0 truncate text-subtle" v-tooltip.top.overflow="askWhy(ask)">{{ askWhy(ask) }}</span>
                </button>
            </li>
        </ul>
    </ChatDockList>
</template>
