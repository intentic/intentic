<script setup lang="ts">
import type { PushReach } from "@intentic/sandbox-contract/schemas/push";
import { Row, SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

// What rings the reader's devices while they are away, on all of them alike, so the row stands under the switch for this
// one and in every window, one that takes no push included. The line says the picked answer.

const t = useT();
const { reach } = defineProps<{ reach: PushReach }>();
const emit = defineEmits<{ choose: [reach: PushReach] }>();

const options = computed(
    () =>
        [
            { label: t(`settings.settingsNotifications.reachAll`), value: `all` },
            { label: t(`settings.settingsNotifications.reachSmart`), value: `smart` },
            { label: t(`settings.settingsNotifications.reachAsks`), value: `asks` },
        ] satisfies readonly { label: string; value: PushReach }[],
);
const lines = computed(
    () =>
        ({
            all: t(`settings.settingsNotifications.reachAllLine`),
            smart: t(`settings.settingsNotifications.reachSmartLine`),
            asks: t(`settings.settingsNotifications.reachAsksLine`),
        }) satisfies Record<PushReach, string>,
);
</script>

<template>
    <Row data-setting="push-reach" icon="bell" :title="t(`settings.settingsNotifications.reach`)" :description="lines[reach]">
        <template #control>
            <SegmentedControl :model-value="reach" :options="options" wrap @update:model-value="(next) => emit(`choose`, next)" />
        </template>
    </Row>
</template>
