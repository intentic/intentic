<script setup lang="ts">
import { Meter } from "@intentic/ui";
import { type Gauge, GAUGE_GLYPH } from "./sandboxFigures";

// One thing that runs out, as a tile of the metrics panel: how full it is, large, over its meter and its own figures,
// with whatever is wrong with it in the warning ink. Pressed, the panel below says who and what uses it.

const { gauge, picked } = defineProps<{ gauge: Gauge; picked: boolean }>();
const emit = defineEmits<{ pick: [] }>();
</script>

<template>
    <button
        type="button"
        data-figure
        :data-gauge="gauge.key"
        :aria-pressed="picked"
        class="flex min-w-0 flex-col gap-2 rounded-lg p-2.5 text-left transition-colors"
        :class="picked ? `bg-content/8` : `hover:bg-content/5`"
        v-tooltip.bottom="gauge.warn ? { ...gauge.hint, tone: `warning` } : gauge.hint"
        @click="emit(`pick`)"
    >
        <span class="flex w-full items-center gap-2">
            <Icon :name="GAUGE_GLYPH[gauge.key]" class="shrink-0 text-base" :class="picked ? `text-accent` : `text-subtle`" />
            <span class="truncate text-xs font-medium" :class="picked ? `text-content` : `text-muted`">{{ gauge.label }}</span>
            <span class="ml-auto shrink-0 text-lg leading-none font-semibold tabular-nums" :class="gauge.warn ? `text-warning` : `text-content`">{{
                gauge.percent ?? `–`
            }}</span>
        </span>
        <Meter
            :value="gauge.fraction"
            :held="gauge.held"
            size="md"
            class="w-full"
            :tone="gauge.warn ? `warning` : `accent`"
            :label="gauge.label"
            :valuetext="gauge.detail"
        />
        <span class="flex w-full flex-wrap items-center gap-x-2 text-2xs text-muted tabular-nums">
            <span>{{ gauge.detail }}</span>
            <span v-if="gauge.notes.length > 0" data-stalled class="ml-auto flex items-center gap-1 text-warning">
                <Icon name="exclamation-circle" class="shrink-0" />{{ gauge.notes.join(` · `) }}
            </span>
        </span>
    </button>
</template>
