<script setup lang="ts">
import { Picker, Row, RowGroup, RowNote, useNow } from "@intentic/ui";
import { formatClock, formatDayFull } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted } from "vue";
import { clock, clockChanging, clockError, loadTimeZones, setTimeZone, timeZones, zoneOptionsOf } from "../device/intenticOs/clock";
import SettingFailure from "./SettingFailure.vue";

// THE CLOCK: the time and the day as this computer has them, and the time zone they are said in, found by its city. The
// network sets the clock; only when it does not is there anything to say about that.

const t = useT();
onMounted(() => void loadTimeZones());

const now = useNow(true, 60_000);
// In the zone ic just said, not the page's own: the two are the same but for the moment after a change.
const time = computed(() => formatClock(now.value, clock.value?.timezone));
const day = computed(() => formatDayFull(now.value, clock.value?.timezone));

const zones = computed(() =>
    clock.value === undefined || timeZones.value === undefined ? [] : zoneOptionsOf(timeZones.value, clock.value.timezone, Date.now()),
);
const pick = (zone: string | undefined): void => {
    if (zone !== undefined && zone !== clock.value?.timezone) {
        void setTimeZone(zone);
    }
};
</script>

<template>
    <div class="flex flex-col gap-6" :aria-busy="clockChanging">
        <SettingFailure v-model="clockError" :title="t(`desktop.os.clock.didntChange`)" />
        <RowGroup v-if="clock">
            <RowNote variant="block">
                <p class="text-4xl leading-tight font-semibold tabular-nums">{{ time }}</p>
                <p class="mt-1 text-sm text-muted">{{ day }}</p>
            </RowNote>
            <Row :title="t(`desktop.os.clock.zone`)">
                <template #control>
                    <Picker
                        v-if="zones.length > 0"
                        :model-value="clock.timezone"
                        :options="zones"
                        variant="ghost"
                        class="shrink-0"
                        :disabled="clockChanging"
                        :search-threshold="0"
                        :aria-label="t(`desktop.os.clock.zone`)"
                        :header="t(`desktop.os.clock.zone`)"
                        @update:model-value="pick"
                    />
                </template>
            </Row>
            <RowNote v-if="!clock.synced" icon="exclamation-circle" tone="warning">{{ t(`desktop.os.clock.notSynced`) }}</RowNote>
        </RowGroup>
    </div>
</template>
