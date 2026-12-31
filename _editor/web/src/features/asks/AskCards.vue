<!-- The asks that are no chat's (boardAsks.ts), under the agents' cards in Attention: a few at rest, the rest a press away, so a
     long queue of posts never pushes what an agent asked off the screen. Under a search, every match. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { CardFit } from "../agents/board/view/boardGrid";
import AskCard from "./AskCard.vue";
import type { BoardAsk } from "./boardAsks";

const { asks, fit = `full`, query = ``, matchCase = false } = defineProps<{ asks: readonly BoardAsk[]; fit?: CardFit; query?: string; matchCase?: boolean }>();

const t = useT();
const now = useNow(true, 60_000);

const AT_REST = 3;
const all = ref(false);
// One over the few is drawn: a press to see one card is longer than the card.
const folds = computed(() => query === `` && asks.length > AT_REST + 1);
const shown = computed(() => (folds.value && !all.value ? asks.slice(0, AT_REST) : asks));
</script>

<template>
    <AskCard v-for="ask in shown" :key="ask.key" :ask="ask" :fit="fit" :now="now" :query="query" :match-case="matchCase" />
    <button v-if="folds" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `self-start px-4`)" :aria-expanded="all" @click="all = !all">
        {{ all ? t(`ui.action.showFewer`) : t(`agents.batches.more`, { count: asks.length - AT_REST }) }}
    </button>
</template>
