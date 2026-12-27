<!-- A machine this sandbox already reaches, listed on the tile that would give it the door it lacks. -->
<script setup lang="ts">
import { Button, Row } from "@intentic/ui";
import ConnectionMark from "../../../../parts/capabilities/ConnectionMark.vue";
import type { DeviceConnection } from "../../model/deviceConnections";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { capitalized } from "../secrets/secretFacts";
import ConnectionLine from "./ConnectionLine.vue";

const t = useT();

const { device } = defineProps<{
    device: DeviceConnection;
    /** Its sync is being cut off. */
    leaving?: boolean;
}>();
const emit = defineEmits<{ connect: []; disconnect: [] }>();

const line = computed(() => [device.tone === `success` ? `` : capitalized(device.state), device.detail].filter((fact) => fact !== ``).join(` · `));
</script>

<template>
    <Row lead="face" :inert="leaving || undefined" class="transition-opacity" :class="leaving ? `opacity-60` : ``" :aria-busy="leaving">
        <!-- The same mark, word and colour the Devices board gives this machine; one list, read twice. -->
        <template #lead="{ mark }">
            <ConnectionMark :mark="device.mark" :name="device.title" :size="mark" :tone="device.tone" :label="capitalized(device.state)" :busy="leaving" />
        </template>
        <template #title>
            <span class="flex min-w-0 items-baseline gap-2">
                <span class="min-w-0 truncate">{{ device.title }}</span>
                <span v-if="leaving" class="shrink-0 text-2xs font-normal text-muted" role="status">{{ t(`capabilities.connectionActions.disconnectingNow`) }}</span>
            </span>
        </template>
        <template #description>
            <!-- What it cannot do first: why it is listed here without being a connection. -->
            <ConnectionLine :state="{ label: device.note, tone: `warning` }" :facts="line" />
        </template>
        <template #control>
            <!-- Both verbs the row has, since a machine listed under "your connections" the reader cannot end is a dead end: this
             one holds no capability to remove, so ending its desktop sync is the only removal it has. -->
            <span class="flex items-center gap-1">
                <Button :label="t(`ui.action.disconnect`)" size="small" tier="quiet" tone="danger" @click="emit(`disconnect`)">
                    <template #icon><Icon name="times" /></template>
                </Button>
                <Button :label="t(`ui.action.connect`)" size="small" tier="quiet" @click="emit(`connect`)">
                    <template #icon><Icon name="plug" /></template>
                </Button>
            </span>
        </template>
    </Row>
</template>
