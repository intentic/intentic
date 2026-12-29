<!-- WHERE THE ADDRESS BAR SEARCHES, in the browser's menu: the engine by its name, and the others under it once it is pressed. -->
<script setup lang="ts">
import { SEARCH_ENGINES, type SearchEngine } from "@intentic/sandbox-contract/schemas/browsing";
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ref } from "vue";
import { engineName } from "../../features/browsers/omnibox/engines";
import { useSearchEngineChoice } from "../../features/browsers/omnibox/searchEngineChoice";

const { row } = defineProps<{
    /** How a row of the menu it is in is drawn. */
    row: string;
}>();

const t = useT();
const { engine, choose } = useSearchEngineChoice();
const isOpen = ref(false);
const pick = (chosen: SearchEngine): void => {
    choose(chosen);
    isOpen.value = false;
};
</script>

<template>
    <button type="button" :class="row" :aria-expanded="isOpen" @click="isOpen = !isOpen">
        <Icon name="globe" class="shrink-0 text-2xs text-muted" />
        <span class="min-w-0 flex-1 truncate">{{ t(`browsers.history.searchEngine`) }}</span>
        <span class="shrink-0 text-2xs text-muted">{{ engineName(engine) }}</span>
        <Icon :name="isOpen ? `chevron-up` : `chevron-down`" class="shrink-0 text-3xs text-subtle" />
    </button>
    <div v-if="isOpen" class="flex flex-col gap-0.5" role="radiogroup" :aria-label="t(`browsers.history.searchEngine`)">
        <button v-for="one in SEARCH_ENGINES" :key="one" type="button" role="radio" :aria-checked="one === engine" :class="row" @click="pick(one)">
            <Icon name="check" class="shrink-0 text-2xs text-muted" :class="one === engine ? `` : `invisible`" />
            <span class="min-w-0 flex-1 truncate">{{ engineName(one) }}</span>
        </button>
    </div>
</template>
