<!-- The asks that are no chat's (boardAsks.ts), under the agents' cards in Attention: a few at rest, the rest a press away, so a
     long queue of posts never pushes what an agent asked off the screen. Under a search, every match. -->
<script setup lang="ts">
import { Fold, ui } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { CardFit } from "../agents/board/view/boardGrid";
import AskCard from "./AskCard.vue";
import { asksAtRest, type BoardAsk } from "./boardAsks";

const { asks, fit = `full`, query = ``, matchCase = false, spans = false } = defineProps<{
    asks: readonly BoardAsk[];
    fit?: CardFit;
    query?: string;
    matchCase?: boolean;
    /** Its lane sets its cards two abreast (LaneGroupBlock). */
    spans?: boolean;
}>();

const t = useT();
const now = useNow(true, 60_000);

const past = computed(() => (query === `` ? asks.length - asksAtRest(asks.length) : 0));
const few = computed(() => asks.length - past.value);
</script>

<template>
    <AskCard v-for="ask in asks.slice(0, few)" :key="ask.key" :ask="ask" :fit="fit" :now="now" :query="query" :match-case="matchCase" />
    <Fold v-if="past > 0" v-slot="{ open, press }" class="col-span-full" :body="spans ? `grid grid-cols-2 items-start gap-4` : `flex flex-col gap-4`">
        <template v-if="open"><AskCard v-for="ask in asks.slice(few)" :key="ask.key" :ask="ask" :fit="fit" :now="now" /></template>
        <button v-bind="press" :class="ui.textButton({ tone: `quiet`, size: `xs` }, `col-span-full self-start justify-self-start px-4`)">
            {{ open ? t(`ui.action.showFewer`) : t(`agents.batches.more`, { count: past }) }}
        </button>
    </Fold>
</template>
