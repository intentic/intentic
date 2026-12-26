<!-- The composer's effort ladder (EffortMeter) as a picture small enough for a line of text: as many bars as the model has
     tiers, lit up to the one it runs at. `ink` draws it in the ink of its line, for a filled button, where the ladder's own
     shades would not show. -->
<script setup lang="ts">
import { effortRungFill } from "../../models/providers/effortScale";

const { rungs, rung = -1, ink = false } = defineProps<{
    rungs: number;
    /** The tier it runs at, from 0; left out, none is lit. */
    rung?: number | undefined;
    ink?: boolean;
}>();

const lit = (index: number): boolean => index <= rung;
</script>

<template>
    <span v-if="rungs > 0" class="flex shrink-0 items-end" :class="ink ? `gap-0.5` : `gap-px`" data-effort-rungs aria-hidden="true">
        <span
            v-for="(_, index) in rungs"
            :key="index"
            class="h-2.5 rounded-xs"
            :class="ink ? [`w-0.5 bg-current`, lit(index) ? `` : `opacity-35`] : [`w-0.75`, lit(index) ? `` : `bg-content/15`]"
            :style="ink || !lit(index) ? undefined : { backgroundColor: effortRungFill(index, rungs) }"
        ></span>
    </span>
</template>
