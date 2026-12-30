<script setup lang="ts">
import { Meter } from "@intentic/ui";
import { computed } from "vue";
import type { MachineHours } from "../../../models/hosted-plan/hostedHours";

// One machine's hours, drawn the same way wherever they are shown (Billing's list, the sandbox's own Usage tab): whose
// hours they are, one line about what is left, and a bar saying the same thing, so colour never carries it alone. Hours
// counted against no limit get the line and no bar, since there is nothing to fill.

// `grow`: the fill extends from empty to the hours used as the meter is drawn (motion.css `ui-grow-x`), where the hours
// are the figure the reader came for (the usage view, Billing's machines).
const props = defineProps<{ hours: MachineHours; grow?: boolean }>();

const spent = computed(() => props.hours.meter !== undefined && props.hours.meter.remainingMinutes === 0);
const low = computed(() => props.hours.meter !== undefined && props.hours.meter.fraction <= 0.125);
</script>

<template>
    <div class="flex flex-col gap-1.5">
        <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <span class="text-xs font-medium text-content">{{ props.hours.label }}</span>
            <span class="text-2xs tabular-nums" :class="spent ? `text-warning` : `text-muted`">{{ props.hours.line }}</span>
        </div>
        <Meter v-if="props.hours.meter" :value="props.hours.meter.fraction" :tone="low ? `warning` : `accent`" :grow="props.grow" />
    </div>
</template>
