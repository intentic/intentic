<!-- THIS SANDBOX'S SHARE OF ITS COMPUTER, and the one form that changes it. The Devices tab can change it too, but only for
     a reader who knows which machine to open first. The row is its memory and cores; the rest of what it was given is on
     the hover card. Drawn only where its computer is connected and lists it, since there is no other door to send a change
     through. Changing it is a device op, maintainer and up at the daemon (`manageDeviceSandbox`): below that it is read. -->
<script setup lang="ts">
import { capsSummary, type ResourcesForm, SandboxResourcesDialog, StatusBadge } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useTier } from "../../../../client/sandbox/useTier";
import { useSelfResources } from "../../../../models/sandbox/devices/useSelfResources";
import ResourcesHint from "../hints/ResourcesHint.vue";
import OverviewSettingRow from "./OverviewSettingRow.vue";
import OverviewValue from "./OverviewValue.vue";

const { machine } = defineProps<{
    /** The computer it runs on, as the page names it. */
    machine: string;
}>();

const t = useT();
const sandbox = useSandbox();
const { canShip } = useTier();
const own = useSelfResources();
const { row, engine, pending } = own;

const answer = computed(() => (own.current.value === undefined ? undefined : (capsSummary(own.current.value) ?? t(`sandbox.sandboxOverview.resourcesAll`))));
// A saved shape is a change still waiting for a restart, so the row says it and not only the form.
const waits = computed(() => own.current.value?.desired !== undefined || own.current.value?.saved !== undefined);

const resizing = ref(false);
// The sandbox recreates under this page, so success is the reconnect, not a sentence here. Only a refusal the machine
// actually sent has anything to say, and it is the composable's, so the chat's memory notice shows the same one.
const refused = computed(() => {
    const failure = own.failure.value;
    return failure === undefined ? undefined : (failure.detail ?? failure.title);
});
const applyResize = async (shape: ResourcesForm): Promise<void> => {
    resizing.value = false;
    await own.apply(shape);
};
// Saving leaves the sandbox running, so unlike Apply this one answers: the row picks up "changes on restart".
const saveResize = async (shape: ResourcesForm | undefined): Promise<void> => {
    resizing.value = false;
    await own.save(shape);
};
</script>

<template>
    <OverviewSettingRow v-if="row && answer" data-setting="overview-resources" icon="memory" :label="t(`sandbox.sandboxOverview.resources`)">
        <template #hint><ResourcesHint :row="row" :engine="engine" :machine="machine" /></template>
        <!-- In flight, the press gives way to what it set going: a value that still looked pressable answered nothing for
             the seconds before the sandbox drops. -->
        <OverviewValue
            :text="answer"
            :mark="canShip && pending === undefined ? `pencil` : undefined"
            :verb="t(`sandbox.sandboxOverview.change`)"
            @click="resizing = canShip && pending === undefined"
        >
            <template v-if="canShip && pending !== undefined" #aside>
                <span role="status" data-testid="overview-resize-pending" class="flex min-w-0 items-center gap-1.5">
                    <Icon name="spinner" spin class="shrink-0" aria-hidden="true" />
                    <span class="truncate">{{
                        pending === `apply` ? t(`sandbox.sandboxOverview.resizeRestarting`) : t(`sandbox.sandboxOverview.resizeSaving`)
                    }}</span>
                </span>
            </template>
            <template v-else-if="waits" #aside>
                <StatusBadge size="xs" variant="info" icon="refresh" :label="t(`ui.deviceDetail.changesOnRestart`)" />
            </template>
        </OverviewValue>
        <template v-if="refused !== undefined" #below>
            <p class="text-warning">{{ refused }}</p>
        </template>
        <!-- Recreates the container serving this page, so it warns before it is applied and the reconnect is the answer. -->
        <SandboxResourcesDialog
            v-if="canShip && own.reshapable.value"
            :open="resizing"
            :name="sandbox.active.value?.name ?? own.slug.value ?? ``"
            :current="own.current.value"
            :engine="engine"
            :self-warning="true"
            :can-save="own.canSave.value"
            @cancel="resizing = false"
            @apply="applyResize"
            @save="saveResize"
        />
    </OverviewSettingRow>
</template>
