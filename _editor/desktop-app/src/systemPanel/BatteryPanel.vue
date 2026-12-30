<script setup lang="ts">
import { Meter } from "@intentic/ui";
import type { IntenticOsBarStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { batteryOf } from "./battery";
import PanelHead from "./PanelHead.vue";

// THE BATTERY, under its sign: how full it is, as a number and a bar, and what it is doing (charging, full, running down,
// running low), drawn from the bar's own reading, which the app pushes every few seconds. The screen off and asleep are the
// power's, under the sign beside it (PowerPanel.vue), on a machine with no battery too.

const t = useT();
const { status } = defineProps<{ status: IntenticOsBarStatus | undefined }>();

const battery = computed(() => batteryOf(status?.power));
const tone = computed(() => {
    const state = battery.value?.state;
    return state === `low` ? `warning` : state === `charging` || state === `full` ? `success` : `accent`;
});
const stateWord = computed(() => {
    const state = battery.value?.state;
    return state === undefined ? t(`desktop.os.power.unread`) : state === `unknown` ? undefined : t(`desktop.os.power.${state}`);
});
</script>

<template>
    <div class="flex flex-col gap-2.5 pb-1">
        <PanelHead :title="t(`desktop.os.power.title`)" :note="stateWord">
            <span v-if="battery" class="shrink-0 text-sm font-medium text-content tabular-nums">{{
                t(`desktop.os.power.percent`, { percent: battery.percent })
            }}</span>
        </PanelHead>
        <Meter v-if="battery" :tone :value="battery.percent / 100" :label="t(`desktop.os.power.level`)" />
    </div>
</template>
