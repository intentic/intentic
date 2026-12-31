<!-- The asks that are no chat's (boardAsks.ts), under the agents' cards in Attention: a few at rest, the rest a press away, so a
     long queue of posts never pushes what an agent asked off the screen. Under a search, every match. -->
<script setup lang="ts">
import { ui } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { CardFit } from "../agents/board/view/boardGrid";
import AskCard from "./AskCard.vue";
import { asksAtRest, type BoardAsk } from "./boardAsks";

const { asks, fit = `full`, query = ``, matchCase = false } = defineProps<{ asks: readonly BoardAsk[]; fit?: CardFit; query?: string; matchCase?: boolean }>();

const t = useT();
const now = useNow(true, 60_000);

const all = ref(false);
const past = computed(() => (query === `` ? asks.length - asksAtRest(asks.length) : 0));
const shown = computed(() => (all.value ? asks : asks.slice(0, asks.length - past.value)));
</script>

<template>
    <AskCard v-for="ask in shown" :key="ask.key" :ask="ask" :fit="fit" :now="now" :query="query" :match-case="matchCase" />
    <button v-if="past > 0" type="button" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `self-start px-4`)" :aria-expanded="all" @click="all = !all">
        {{ all ? t(`ui.action.showFewer`) : t(`agents.batches.more`, { count: past }) }}
    </button>
</template>
