<script setup lang="ts">
import { useSessionFigure } from "./sessionFigure";

// One card's share of the board's geek metrics, as one figure in its stats row beside its diff and cost: the memory
// (resident + swap) and CPU of its conversation, of everything grouped under it (a run's steps) and of every subagent it
// spawned, whichever card that is drawn on (liveMetrics.cardUsages). A figure counting subagents wears their glyph, and
// its hover says the card's own share apart; tinted when it holds a quarter of the sandbox. A row of its own on every
// working card was the loudest line on the board; where the memory went across all of them is the metrics panel's list
// (SandboxMetricsDetails.vue). Draws nothing unless the board provides a reading that names this card (sessionFigure.ts).

const props = defineProps<{
    // The card's key: its conversation's id, or a run's runCardKey.
    card: string;
}>();

const figure = useSessionFigure(() => props.card);
</script>

<template>
    <span
        v-if="figure !== undefined"
        v-tooltip.top="figure.hint"
        data-session-metrics
        class="inline-flex shrink-0 items-center gap-1 font-mono tabular-nums"
        :class="figure.heavy ? `text-warning` : ``"
    >
        <Icon v-if="figure.subagents" name="subagents" data-with-subagents class="shrink-0" />
        <span>{{ figure.short }}</span>
    </span>
</template>
