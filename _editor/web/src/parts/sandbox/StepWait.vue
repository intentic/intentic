<!-- A STEP WITH NOTHING TO PRESS: what is under way, how far or how long, and what it means meanwhile. The bar is the only
     thing that moves, so no button beside it spins as well. -->
<script setup lang="ts">
import type { IconName } from "@intentic/ui";
import ProgressBar from "primevue/progressbar";

const { headline, icon, figure, percent, note } = defineProps<{
    headline: string;
    icon?: IconName | undefined;
    /** At the line's end: how long it has run; the percent itself where there is one. */
    figure?: string | undefined;
    /** 0–100 where it is measured; absent draws a bar without an end. */
    percent?: number | undefined;
    note?: string | undefined;
}>();
</script>

<template>
    <div class="flex flex-col gap-2.5" role="status" aria-live="polite">
        <div class="flex items-center gap-2 text-xs">
            <Icon v-if="icon" :name="icon" class="shrink-0 text-link" aria-hidden="true" />
            <span class="min-w-0 flex-1 font-medium text-content">{{ headline }}</span>
            <!-- Not read out each second: the headline is what changes with the step. -->
            <span v-if="percent !== undefined || figure" aria-live="off" class="shrink-0 font-mono text-2xs tabular-nums text-muted">{{
                percent === undefined ? figure : `${percent}%`
            }}</span>
        </div>
        <ProgressBar :value="percent ?? 0" :mode="percent === undefined ? `indeterminate` : `determinate`" :show-value="false" class="h-1.5" :aria-label="headline" />
        <p v-if="note" class="text-2xs text-subtle">{{ note }}</p>
    </div>
</template>
