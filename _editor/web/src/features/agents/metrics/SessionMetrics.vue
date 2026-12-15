<script setup lang="ts">
import { formatFixed, formatPercent } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, inject } from "vue";
import { CARD_METRICS_KEY, cardMetricsOf, LIVE_METRICS_KEY, sessionHeavy } from "../../../models/sandbox/liveMetrics";
import type { Tip } from "@intentic/ui";
import { sessionTip } from "./sandboxFigures";

// One card's share of the board's geek metrics, as one figure in its stats row beside its diff and cost: the memory
// (resident + swap) and CPU of its conversation, of everything grouped under it (a run's steps) and of every subagent it
// spawned, whichever card that is drawn on (liveMetrics.cardUsages). A figure counting subagents wears their glyph, and
// its hover says the card's own share apart; tinted when it holds a quarter of the sandbox. A row of its own on every
// working card was the loudest line on the board; where the memory went across all of them is the metrics panel's list
// (SandboxMetricsDetails.vue). Draws nothing unless the board provides a reading that names this card, which is also
// why a card never starts a read of its own.

const t = useT();

const props = defineProps<{
    // The card's key: its conversation's id, or a run's runCardKey.
    card: string;
}>();

const metrics = inject(LIVE_METRICS_KEY, undefined);
const cards = inject(CARD_METRICS_KEY, undefined);

// The figure is as narrow as the card's stats row needs and no more precise than a glance reads: memory in gigabytes
// to one decimal ("0.3 GB", whole from ten up), CPU in whole percent ("0%"), a slash between them, and an icon only for
// a figure that counts subagents. The hover keeps the exact figures (MiB, a tenth of a percent).
const GIB = 1024 ** 3;
const gigabytes = (bytes: number): string => {
    const value = bytes / GIB;
    if (value >= 10) {
        return `${formatFixed(Math.round(value), 0)} GB`;
    }
    // A conversation holding a few megabytes reads as under the figure's step, never as holding nothing.
    return value < 0.05 ? `<${formatFixed(0.1, 1)} GB` : `${formatFixed(value, 1)} GB`;
};
// Strings and a flag, so this leaf redraws only when what it says changes rather than on every reading the board takes.
const figure = computed<{ readonly short: string; readonly hint: Tip; readonly heavy: boolean; readonly subagents: boolean } | undefined>(() => {
    const reading = metrics?.value;
    const session = reading === undefined ? undefined : cardMetricsOf(reading, cards?.value).usage.get(props.card);
    if (reading === undefined || session === undefined) {
        return undefined;
    }
    return {
        short: [gigabytes(session.memoryBytes), ...(session.cpuPercent === undefined ? [] : [formatPercent(session.cpuPercent, 0)])].join(`/`),
        hint: sessionTip(t, session),
        heavy: sessionHeavy(session.memoryBytes, reading.sandbox),
        subagents: session.subagents > 0,
    };
});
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
