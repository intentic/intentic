<!-- What a card's branch changed, "+641 −63": on its facts line (CardFacts), or on a stack's title row (CardStackFigures).
     A label, not a control: a click on it selects the card like anywhere else (the bar's icons open the review). Red and
     green mark a live diff; a receipt flattens it to the line's own ink. Drawn only once it counts a line, since renames
     alone change none. -->
<script setup lang="ts">
import { formatCompact } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { useVocabulary } from "../../../../../workbench/views/vocabulary";
import { diffTip } from "../cardPresses";

const props = defineProps<{ agent: FleetAgent; receipt: boolean }>();

const t = useT();
const diff = computed(() => (props.agent.diff === undefined || props.agent.diff.insertions + props.agent.diff.deletions === 0 ? undefined : props.agent.diff));
// Work its next turn lands by itself has no press on the card, so the figure says where it is headed.
const words = useVocabulary();
const headed = computed(() => (props.agent.landsWithNextTurn === true ? words.value.landsWithNextTurn : undefined));
</script>

<template>
    <span
        v-if="diff !== undefined"
        class="shrink-0 font-mono tabular-nums"
        :aria-label="t(`agents.agentCard.viewChangesCount`, { added: diff.insertions, removed: diff.deletions })"
        v-tooltip.top="diffTip(diff, headed)"
        data-card-diff
    >
        <span :class="receipt ? '' : 'text-success'">+{{ formatCompact(diff.insertions) }}</span>
        <span :class="receipt ? '' : 'text-danger'"> −{{ formatCompact(diff.deletions) }}</span>
    </span>
</template>
