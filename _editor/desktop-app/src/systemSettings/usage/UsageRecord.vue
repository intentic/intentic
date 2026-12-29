<script setup lang="ts">
import type { IntenticOsTelemetry } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { Row, RowGroup, RowNote, SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { setTelemetry, telemetryChanging, telemetryError } from "../../device/intenticOs/usage/usage";
import SettingFailure from "../SettingFailure.vue";

// WHERE THESE FIGURES ARE KEPT, the section's one setting: on this computer, there and for the sandbox it is connected to,
// or nowhere. Under it, always, what is recorded and what is not, and that Off deletes what was kept.

const t = useT();
const { telemetry } = defineProps<{ telemetry: IntenticOsTelemetry }>();

/** What was picked, from the press on. */
const picked = computed(() => telemetryChanging.value ?? telemetry);
const options = computed(() =>
    ([`local`, `send`, `off`] as const).map((value) => ({ value, label: t(`desktop.os.usage.record.${value}`), disabled: telemetryChanging.value !== undefined })),
);
</script>

<template>
    <div class="flex flex-col gap-3">
        <SettingFailure v-model="telemetryError" :title="t(`desktop.os.usage.record.didntChange`)" />
        <RowGroup :aria-busy="telemetryChanging !== undefined">
            <Row wide-control :title="t(`desktop.os.usage.record.title`)" :description="t(`desktop.os.usage.record.${picked}Is`)">
                <template #control>
                    <SegmentedControl
                        wrap
                        class="ml-auto"
                        :options="options"
                        :model-value="picked"
                        :aria-label="t(`desktop.os.usage.record.title`)"
                        @update:model-value="(to: IntenticOsTelemetry) => void setTelemetry(to)"
                    />
                </template>
            </Row>
            <RowNote icon="lock">{{ t(`desktop.os.usage.record.what`) }}</RowNote>
        </RowGroup>
    </div>
</template>
