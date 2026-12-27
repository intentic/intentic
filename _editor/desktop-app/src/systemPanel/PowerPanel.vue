<script setup lang="ts">
import type { IntenticOsBarStatus } from "@intentic/sandbox-contract/schemas/intentic-os";
import { Row } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { loadPower, power, restError, restScreen, sleepNow } from "../device/intenticOs/power";
import SettingFailure from "../systemSettings/SettingFailure.vue";
import { batteryOf } from "./battery";
import PanelHead from "./PanelHead.vue";

// THE BATTERY, under its sign: how full it is, as a number and a bar, and what it is doing (charging, full, running down,
// running low), drawn from the bar's own reading, which the app pushes every few seconds. Under it the two ways to spend less
// of it: the screen dark, which stops nothing, and asleep, which stops everything and says so.

const t = useT();
const { status } = defineProps<{ status: IntenticOsBarStatus | undefined }>();
const emit = defineEmits<{ close: [] }>();

void loadPower();
const rest = (make: () => Promise<void>): void => {
    void make().then(() => {
        if (restError.value === undefined) {
            emit(`close`);
        }
    });
};
const ways = computed(() => [
    { id: `rest`, icon: `screen` as const, name: t(`desktop.os.power.darkNow`), what: t(`desktop.os.power.goesOn`), press: restScreen },
    ...(power.value?.canSleep === true
        ? [{ id: `sleep`, icon: `moon` as const, name: t(`desktop.os.power.sleep`), what: t(`desktop.os.power.stops`), press: sleepNow }]
        : []),
]);

const battery = computed(() => batteryOf(status?.power));
const fill = computed(() => {
    const state = battery.value?.state;
    return state === `low` ? `bg-warning` : state === `charging` || state === `full` ? `bg-success` : `bg-link`;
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
        <div
            v-if="battery"
            class="h-1.5 overflow-hidden rounded-full bg-content/10"
            role="meter"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-valuenow="battery.percent"
            :aria-label="t(`desktop.os.power.level`)"
        >
            <div class="h-full rounded-full" :class="fill" :style="{ width: `${battery.percent}%` }" />
        </div>
        <SettingFailure
            :model-value="restError?.reason"
            :title="restError?.of === `sleep` ? t(`desktop.os.power.didntSleep`) : t(`desktop.os.power.didntRest`)"
            @update:model-value="restError = undefined"
        />
        <div v-if="power" class="-mx-1 flex flex-col">
            <Row
                v-for="way in ways"
                :key="way.id"
                as="button"
                density="dense"
                class="rounded-md"
                :icon="way.icon"
                :title="way.name"
                :description="way.what"
                :data-rest="way.id"
                @click="rest(way.press)"
            />
        </div>
    </div>
</template>
