<script setup lang="ts">
import { type PickerOption, Picker, Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { NEVER, power, powerChanging, powerError, restError, setDarkAfter, setLidClosed, waitOptionsOf } from "../device/intenticOs/power";
import SettingFailure from "./SettingFailure.vue";

// WHEN THIS COMPUTER RESTS: how long the screen waits with nobody at it, and what closing the lid does. Sleeping now, like
// restarting and shutting down, is under the power's sign at the end of the bar (systemPanel/PowerPanel.vue), which is above
// this window too: settings hold what stays, not what is done once.

const t = useT();

const waits = computed(() =>
    power.value === undefined
        ? []
        : waitOptionsOf(power.value.darkAfterMinutes, (count) => t(`desktop.os.power.minutes`, { count }, count), t(`desktop.os.power.never`)),
);
const pickWait = (value: string | undefined): void => {
    const minutes = value === undefined || value === NEVER ? null : Number(value);
    if (value !== undefined && minutes !== power.value?.darkAfterMinutes) {
        void setDarkAfter(minutes);
    }
};

const lids = computed<PickerOption[]>(() => [
    { value: `rest`, label: t(`desktop.os.power.keepWorking`) },
    { value: `sleep`, label: t(`desktop.os.power.sleep`) },
]);
const pickLid = (value: string | undefined): void => {
    if ((value === `rest` || value === `sleep`) && value !== power.value?.whenLidClosed) {
        void setLidClosed(value);
    }
};
</script>

<template>
    <div class="flex flex-col gap-6">
        <SettingFailure v-model="powerError" :title="t(`desktop.os.power.didntChange`)" />
        <RowGroup v-if="power" :aria-busy="powerChanging">
            <Row :title="t(`desktop.os.power.screenOff`)">
                <template #control>
                    <Picker
                        :model-value="power.darkAfterMinutes === null ? NEVER : String(power.darkAfterMinutes)"
                        :options="waits"
                        variant="ghost"
                        class="shrink-0"
                        :disabled="powerChanging"
                        :aria-label="t(`desktop.os.power.screenOff`)"
                        :header="t(`desktop.os.power.screenOff`)"
                        @update:model-value="pickWait"
                    />
                </template>
            </Row>
            <!-- Only where there is a lid, and a sleep to choose. -->
            <Row
                v-if="power.lid !== null && power.canSleep"
                :title="t(`desktop.os.power.lid`)"
                :description="power.whenLidClosed === `sleep` ? t(`desktop.os.power.stops`) : t(`desktop.os.power.goesOn`)"
            >
                <template #control>
                    <Picker
                        :model-value="power.whenLidClosed"
                        :options="lids"
                        variant="ghost"
                        class="shrink-0"
                        :disabled="powerChanging"
                        :aria-label="t(`desktop.os.power.lid`)"
                        :header="t(`desktop.os.power.lid`)"
                        @update:model-value="pickLid"
                    />
                </template>
            </Row>
        </RowGroup>
    </div>
</template>
