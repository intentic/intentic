<!-- WHAT IS LEFT OF AN ALLOWANCE, as a bar that drains as turns spend it. A spent one draws no fill and tints its track
     instead, since an empty neutral track is what a missing reading looks like. -->
<script setup lang="ts">
import type { PoolPace } from "../../models/providers/capacity/usagePace";
import { meterFill, meterTint, meterTrack, usageTone } from "../../models/providers/usage/usageStatus";
import PaceMark from "./PaceMark.vue";

const {
    spent,
    pace,
    thin = false,
    quiet = false,
    growStep,
} = defineProps<{
    /** The share spent, in percent; undefined where nothing was read. */
    spent: number | undefined;
    /** Where an even spend would have the fill by now: past it is room to spare, short of it is spending ahead. */
    pace?: PoolPace | undefined;
    /** A figure beside a line of words, or a limit held by the one drawn above it. */
    thin?: boolean;
    /** Not the one the reader is here for: its fill says how much, not how worrying. */
    quiet?: boolean;
    /** Grows in from empty, this many places after the first of its figure (motion.css). */
    growStep?: number | undefined;
}>();
</script>

<template>
    <span class="relative block" aria-hidden="true">
        <span
            class="block overflow-hidden rounded-full"
            :class="[thin ? `h-1` : `h-1.5`, spent === undefined ? `bg-content/10` : meterTrack(spent)]"
        >
            <span
                v-if="spent !== undefined"
                class="ui-meter-fill block h-full rounded-full"
                :class="[quiet ? `text-subtle` : usageTone(spent), { 'ui-grow-x': growStep !== undefined }]"
                :style="{ width: `${meterFill(spent)}%`, ...(quiet ? {} : meterTint(spent)), '--ui-grow-i': growStep }"
            />
        </span>
        <PaceMark :pace="pace" />
    </span>
</template>
