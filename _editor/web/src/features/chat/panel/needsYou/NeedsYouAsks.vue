<!-- The asks as rows of the list of what waits on the reader: each by name and why it is asked, and a press that brings it up. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAskDock } from "../asks/askDock";
import { askLabel, askSort, askWhy } from "../asks/askWords";

/** `up`: the dock's line is one of these, which the list then marks. */
const { up = false } = defineProps<{ up?: boolean }>();
/** One was brought up: the list has done its work. */
const emit = defineEmits<{ brought: [] }>();

const t = useT();
const dock = useAskDock();
const asks = computed(() => dock?.asks.value ?? []);
const standing = computed(() => (up ? dock?.selected.value?.key : undefined));
const bring = (key: string): void => {
    dock?.pick(key);
    emit(`brought`);
};
</script>

<template>
    <!-- A row's glyph stands on the sheet's own inset, its wash 8px round it. -->
    <ul class="-mx-2 flex flex-col" data-asks-list>
        <li v-for="ask in asks" :key="ask.key">
            <button
                type="button"
                class="ui-row-select flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs max-md:py-3"
                :aria-current="ask.key === standing"
                :class="{ 'ui-picked': ask.key === standing }"
                @click="bring(ask.key)"
            >
                <Icon :name="ask.icon" class="shrink-0 text-xs text-accent" />
                <span v-if="askSort(ask, t)" class="shrink-0 text-muted">{{ askSort(ask, t) }}</span>
                <span class="min-w-0 truncate text-content" :class="askWhy(ask) && `max-w-3/5 shrink-0`" v-tooltip.top.overflow="askLabel(ask, t)">{{ askLabel(ask, t) }}</span>
                <span v-if="askWhy(ask)" class="min-w-0 truncate text-subtle" v-tooltip.top.overflow="askWhy(ask)">{{ askWhy(ask) }}</span>
            </button>
        </li>
    </ul>
</template>
