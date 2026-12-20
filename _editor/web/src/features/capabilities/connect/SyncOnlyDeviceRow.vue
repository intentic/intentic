<!-- A machine this sandbox already reaches, listed on the tile that would give it the door it lacks. -->
<script setup lang="ts">
import { Button, Row, StatusBadge } from "@intentic/ui";
import type { DeviceConnection } from "../model/deviceConnections";
import { useT } from "@intentic/ui/i18n";

const t = useT();

defineProps<{ device: DeviceConnection }>();
const emit = defineEmits<{ connect: []; disconnect: [] }>();
</script>

<template>
    <Row>
        <template #title>
            <!-- Mono, and the machine's own name: the string its tools and skills are named after. -->
            <span class="block min-w-0 truncate font-mono">{{ device.title }}</span>
        </template>
        <template #description>
            <span class="flex min-w-0 items-center gap-x-3">
                <!-- One line that gives way in a deliberate order. -->
                <span class="flex min-w-0 items-baseline gap-1">
                    <span v-if="device.detail" class="min-w-0 truncate font-mono text-subtle" v-tooltip.top.overflow="device.detail">{{ device.detail }}</span>
                    <span v-if="device.detail" class="shrink-0 text-subtle">·</span>
                    <span class="shrink-0 text-warning">{{ device.note }}</span>
                </span>
                <!-- The same word and colour the Devices board gives this machine; one list, read twice. -->
                <StatusBadge size="xs" :variant="device.tone" :label="device.state" class="shrink-0" />
            </span>
        </template>
        <template #control>
            <!-- Both verbs the row has, since a machine listed under "your connections" the reader cannot end is a dead end: this
             one holds no capability to remove, so ending its desktop sync is the only removal it has. -->
            <span class="flex items-center gap-1">
                <Button :label="t(`ui.action.disconnect`)" size="small" tier="quiet" tone="danger" @click="emit(`disconnect`)">
                    <template #icon><Icon name="times" /></template>
                </Button>
                <Button :label="t(`ui.action.connect`)" size="small" tier="quiet" @click="emit(`connect`)">
                    <template #icon><Icon name="desktop" /></template>
                </Button>
            </span>
        </template>
    </Row>
</template>
