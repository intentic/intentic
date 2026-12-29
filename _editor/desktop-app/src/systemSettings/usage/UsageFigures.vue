<script setup lang="ts">
import { useT } from "@intentic/ui/i18n";
import type { Measure } from "../../device/intenticOs/usage/usageMeasures";

// ONE FIGURE FOR EACH THING THAT CAN BE USED UP, as presses: the one picked is what the curve and the list under them are
// about. The figure in the warning ink is the one the line above them speaks of.

const t = useT();
const { figures, picked } = defineProps<{
    figures: readonly { readonly measure: Measure; readonly value: string; readonly isShort: boolean }[];
    picked: Measure;
}>();
const emit = defineEmits<{ pick: [measure: Measure] }>();
</script>

<template>
    <div role="group" :aria-label="t(`desktop.os.usage.sortedBy`)" class="grid grid-cols-[repeat(auto-fit,minmax(5rem,1fr))] @md:auto-cols-fr @md:grid-flow-col @md:grid-cols-none">
        <button
            v-for="{ measure, value, isShort } in figures"
            :key="measure"
            type="button"
            :aria-pressed="measure === picked"
            :data-measure="measure"
            class="flex min-w-0 flex-col gap-0.5 rounded-lg px-1.5 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary-500"
            :class="measure === picked ? `bg-content/8` : `hover:bg-content/5`"
            @click="emit(`pick`, measure)"
        >
            <span class="truncate text-xs" :class="measure === picked ? `text-content` : `text-muted`">{{ t(`desktop.os.usage.measure.${measure}`) }}</span>
            <span class="truncate text-base leading-tight font-semibold tabular-nums" :class="isShort ? `text-warning` : `text-content`">{{ value }}</span>
        </button>
    </div>
</template>
