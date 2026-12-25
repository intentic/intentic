<!-- The model ladder with one rung lit: where a job stands on it, beside that rung's name, as the roles' explainer draws it
     (RolesExplainer.vue). Rungs lie flat and one of them is lit, so "Medium" reads as a place on the ladder and never as the
     upright, filling bars of an effort (parts/providers/ModelRun.vue). The lowest is the page's first setup, the cheapest. -->
<script setup lang="ts">
import { computed } from "vue";

const { rungs, at } = defineProps<{
    /** How many setups the ladder has. */
    rungs: number;
    /** Which is lit, counted from the lowest. */
    at: number;
}>();

// More than this do not stay apart in a glyph's height, so a longer ladder is drawn at this many and the lit rung keeps
// its share of the way up.
const MOST = 5;
const TALL = 14;

const drawn = computed(() => Math.min(MOST, Math.max(1, rungs)));
const lit = computed(() => (rungs <= MOST ? at : Math.round((at / (rungs - 1)) * (MOST - 1))));
const pitch = computed(() => TALL / drawn.value);
const bars = computed(() =>
    Array.from({ length: drawn.value }, (_, index) => ({ y: 1 + TALL - pitch.value * (index + 1) + pitch.value * 0.2, on: index === lit.value })),
);
</script>

<template>
    <svg class="ui-icon" viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true">
        <rect
            v-for="bar in bars"
            :key="bar.y"
            x="1"
            :y="bar.y"
            width="14"
            :height="pitch * 0.6"
            :rx="pitch * 0.3"
            fill="currentColor"
            :class="bar.on ? `text-accent` : `opacity-25`"
        />
    </svg>
</template>
