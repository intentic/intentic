<script setup lang="ts">
import { computed } from "vue";

// A tiny circular progress meter. The arc is drawn with `currentColor`, so a Tailwind `text-*` class on the
// element sets its colour (e.g. text-accent, or text-warning past a threshold); the track is a faint
// neutral. Rotated so the arc starts at 12 o'clock and fills clockwise.
// `tintTrack` draws the track in the arc's own colour, faintly: for a meter that drains, an empty ring is a state worth
// its colour (a spent allowance), and a neutral track alone would read the same as no reading at all.
// No `value` is a wait whose length nobody knows: a short arc that turns, until there is a share to draw.
const { value, size = 14, stroke = 2, tintTrack = false } = defineProps<{ value: number | undefined; size?: number; stroke?: number; tintTrack?: boolean }>();

const radius = computed(() => (size - stroke) / 2);
const circumference = computed(() => 2 * Math.PI * radius.value);
// Clamp 0-100 so a stray out-of-range or NaN value can't invert or break the arc.
const safe = computed(() => (value === undefined ? 22 : Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0));
const offset = computed(() => circumference.value * (1 - safe.value / 100));
</script>

<template>
    <svg :width="size" :height="size" :viewBox="`0 0 ${size} ${size}`" class="-rotate-90 shrink-0" :class="{ 'motion-safe:animate-[spin_2.4s_linear_infinite]': value === undefined }" aria-hidden="true">
        <circle
            :cx="size / 2"
            :cy="size / 2"
            :r="radius"
            fill="none"
            :stroke-width="stroke"
            :style="{
                stroke: tintTrack ? 'color-mix(in srgb, currentColor 35%, transparent)' : 'color-mix(in srgb, var(--ui-light) 12%, transparent)',
            }"
        />
        <circle
            :cx="size / 2"
            :cy="size / 2"
            :r="radius"
            fill="none"
            stroke="currentColor"
            :stroke-width="stroke"
            stroke-linecap="round"
            :stroke-dasharray="circumference"
            :stroke-dashoffset="offset"
        />
    </svg>
</template>
