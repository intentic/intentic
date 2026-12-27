<!-- A phone's battery as the bar on its own status line: how full by the fill, amber once it is nearly empty, a bolt and
     green while it charges. The figure is on the hover of whatever row or tile holds it. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { batteryLow, batteryWords, type PhoneBattery } from "./phoneRows";

const t = useT();
const { battery, past = false } = defineProps<{
    battery: PhoneBattery;
    /** What the phone last said, now that it is not answering: drawn a step back. */
    past?: boolean;
}>();

// Nearly empty, the whole of it turns: a sliver of amber alone is a few pixels nobody sees.
const low = computed(() => batteryLow(battery));
const fill = computed(() => (battery.charging ? `bg-success` : low.value ? `bg-warning` : `bg-content/60`));
</script>

<template>
    <span
        class="inline-flex shrink-0 items-center"
        :class="past ? `opacity-60` : ``"
        role="img"
        :aria-label="`${t(`sandbox.phoneRows.battery`)} ${batteryWords(battery)}`"
        data-battery
    >
        <Icon v-if="battery.charging" name="bolt" class="mr-1 text-2xs text-success" aria-hidden="true" />
        <span class="flex h-3 w-6 rounded-sm border p-px" :class="low ? `border-warning` : `border-content/40`" aria-hidden="true">
            <span class="h-full rounded-xs" :class="fill" :style="{ width: `${Math.max(battery.level, 10)}%` }" />
        </span>
        <span class="ml-px h-1.5 w-0.5 rounded-r-full" :class="low ? `bg-warning` : `bg-content/40`" aria-hidden="true" />
    </span>
</template>
