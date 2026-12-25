<!-- THIS SANDBOX'S NETWORK FENCE, a row of the Overview's facts beside its share of the machine: what ic holds for it and
     how that stands, with the press that changes it. A hosted sandbox has no private network around it to fence, and
     says so; one on a machine whose agent and ic cannot fence draws nothing. Changing it is maintainer and up. -->
<script setup lang="ts">
import { deviceEnvironment } from "@intentic/sandbox-contract/schemas/devices";
import { HOST_NATIVE_ENVIRONMENT } from "@intentic/sandbox-contract/schemas/hosts";
import { StatusBadge } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useTier } from "../../../client/sandbox/useTier";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { canFence, fenceParts } from "../../../models/sandbox/devices/egressFlow";
import { useDevices } from "../../../models/sandbox/devices/useDevices";
import { useSelfResources } from "../../../models/sandbox/devices/useSelfResources";
import { useFenceSave } from "../fence/networkFence";
import NetworkFenceDialog from "../fence/NetworkFenceDialog.vue";
import FenceHint from "./hints/FenceHint.vue";
import HintCard from "./hints/HintCard.vue";
import OverviewSettingRow from "./row/OverviewSettingRow.vue";
import OverviewValue from "./row/OverviewValue.vue";

const t = useT();

const sandbox = useSandbox();
const { canShip } = useTier();
const { hostId, slug, row } = useSelfResources();
const { devices } = useDevices({ poll: false });

const hosted = computed(() => (sandbox.active.value?.hosted ?? null) !== null);
const door = computed(() => devices.value.find((device) => device.hostId !== undefined && device.hostId === hostId.value));
const fences = computed(() => door.value !== undefined && canFence(door.value.facts) && slug.value !== undefined);
const status = computed(() => door.value?.sandboxes?.find((box) => box.slug === slug.value)?.egress);
const fence = computed(() => fenceParts(status.value));
// One fact beside the answer: a fence that does not hold before a way through one that does.
const flaw = computed(() => {
    const { tone, advisory, standing } = fence.value;
    return tone === `warning` || tone === `danger` ? { tone, label: advisory ? t(`sandbox.networkFence.stepAround`) : (standing ?? ``) } : undefined;
});

const { opened, show, said, failure } = useFenceSave(() => slug.value);
const target = computed(() => ({
    machineId: door.value?.machineId ?? ``,
    environment: (door.value === undefined ? undefined : deviceEnvironment(door.value)) ?? HOST_NATIVE_ENVIRONMENT,
    slug: slug.value ?? ``,
}));
</script>

<template>
    <OverviewSettingRow v-if="hosted" data-setting="overview-fence" icon="lock" :label="t(`sandbox.networkFence.rowLabel`)">
        <template #hint><HintCard :title="t(`sandbox.networkFence.hosted`)" /></template>
        <OverviewValue :text="t(`sandbox.networkFence.hostedAnswer`)" />
    </OverviewSettingRow>
    <OverviewSettingRow
        v-else-if="fences && row"
        data-setting="overview-fence"
        :icon="fence.on ? `lock` : `unlock`"
        :label="t(`sandbox.networkFence.rowLabel`)"
    >
        <template #hint><FenceHint :status="status" :machine="door?.label ?? ``" /></template>
        <OverviewValue
            :text="fence.answer"
            :mark="canShip ? `pencil` : undefined"
            :verb="t(`sandbox.networkFence.change`)"
            @click="canShip && show()"
        >
            <template v-if="flaw || fence.exceptions" #aside>
                <StatusBadge v-if="flaw" size="xs" :variant="flaw.tone" :label="flaw.label" />
                <span v-else class="truncate">{{ fence.exceptions }}</span>
            </template>
        </OverviewValue>
        <template v-if="said || (failure && !opened)" #below>
            <span v-if="said" class="text-subtle" role="status">{{ said }}</span>
            <span v-else class="text-danger" role="alert">{{ failure }}</span>
        </template>
        <NetworkFenceDialog
            v-if="canShip && hostId !== undefined"
            :open="opened"
            :machine="door?.label ?? ``"
            :host-id="hostId"
            :target="target"
            :status="status"
            @close="opened = false"
        />
    </OverviewSettingRow>
</template>
