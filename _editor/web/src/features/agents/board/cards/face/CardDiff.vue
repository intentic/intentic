<!-- What a card's branch changed, "+641 −63": on its facts line (CardFacts), or on a stack's title row (CardStackFigures).
     A label, not a control: a click on it selects the card like anywhere else (the bar's icons open the review). Red and
     green mark a live diff; a receipt flattens it to the line's own ink. Drawn for a coder only, and only once it counts
     a line, since renames alone change none. -->
<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useAudience } from "../../../../../app/useAudience";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { diffCount, diffTip } from "../cardPresses";

const props = defineProps<{ agent: FleetAgent; receipt: boolean }>();

const t = useT();
const { maker } = useAudience();
const diff = computed(() => (maker.value || props.agent.diff === undefined || props.agent.diff.insertions + props.agent.diff.deletions === 0 ? undefined : props.agent.diff));
</script>

<template>
    <span
        v-if="diff !== undefined"
        class="shrink-0 font-mono tabular-nums"
        :aria-label="t(`agents.agentCard.viewChangesCount`, { added: diff.insertions, removed: diff.deletions })"
        v-tooltip.top="diffTip(diff)"
        data-card-diff
    >
        <span :class="receipt ? '' : 'text-success'">+{{ diffCount(diff.insertions) }}</span>
        <span :class="receipt ? '' : 'text-danger'"> −{{ diffCount(diff.deletions) }}</span>
    </span>
</template>
