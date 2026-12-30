<!-- Adding a device, one question at a time: which kind, what to do on it, and it is here. Nothing asks for a name or walks
     through switches first (useAddDevice.ts), and a sandbox's files on a computer are a dialog of their own
     (../sync/SyncFolderDialog.vue). The middle step is the pairing the Connections page draws, whole.
     (2026-12-28: the owner pressed Add a device to add a PC and met a folder to sync and "Set up on" the computers that
     were already there.) -->
<script setup lang="ts">
import { BrandMark, Button, Modal, Notice, Row, RowGroup, SegmentedControl, ui, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { type RouteLocationRaw, useRouter } from "vue-router";
import GrantChips from "../../../../components/GrantChips.vue";
import { here, page } from "../../../../lib/routes/links";
import { entryName } from "../../../../models/capabilities/catalogCopy";
import { phoneGrants } from "../../../../models/capabilities/connections";
import { entryMark, isDefaultName } from "../../../../models/capabilities/tiles";
import { useExtensions } from "../../../../models/extensions/useExtensions";
import { usePhoneDoors } from "../../../../models/phone-rules/usePhoneRules";
import { boardRoute, capabilityRoute, deviceRoute, phoneRoute } from "../../../../models/sandbox/devices/deviceLinks";
import type { MachineRow } from "../../../../models/sandbox/devices/deviceRows";
import { machineGrantChips } from "../../../../models/sandbox/devices/deviceSwitches";
import HostConnectDialog from "../../../capabilities/connect/hosts/HostConnectDialog.vue";
import PhoneConnectDialog from "../../../capabilities/connect/PhoneConnectDialog.vue";
import StateMark from "../StateMark.vue";
import DeviceKindTiles from "./DeviceKindTiles.vue";
import type { DeviceAdd } from "./deviceAdds";
import type { AddDevice } from "./useAddDevice";

const t = useT();

const { adding, rows } = defineProps<{
    adding: AddDevice;
    /** The board's computers, where one that was just added is looked up to be opened. */
    rows: readonly MachineRow[];
}>();

const { open, kinds, step, draft, ready, error, answers, access, accessChoices, taken, added, askedAgain, ownName } = adding;

const router = useRouter();
const { mobile } = useDevice();
const { contributionOf } = useExtensions();
const doors = usePhoneDoors();

const entry = computed(() => draft.value?.entry);
const header = computed(() =>
    step.value === `kind` || entry.value === undefined
        ? t(`sandbox.words.addDevice`)
        : step.value === `added`
          ? t(`sandbox.addDevice.connected`)
          : t(`sandbox.addDevice.connect`, { kind: entryName(entry.value) }),
);

const install = computed(() => {
    const tile = draft.value?.entry;
    const contribution = tile === undefined ? undefined : contributionOf(tile.kind, tile.id);
    return (contribution?.kind === `phone` ? contribution.install : undefined) ?? ``;
});
const grants = computed(() => {
    const on = draft.value;
    return on === undefined || on.entry.kind !== `phone`
        ? machineGrantChips(answers.value)
        : phoneGrants({ id: on.id, kind: on.entry.kind, config: answers.value, status: { state: `pending` }, secrets: [] });
});

// What it calls itself, before its card has taken that name and while it reconnects under it; the kind until it has said.
const addedName = computed(() => {
    const device = added.value;
    return device === undefined ? `` : (ownName(device) ?? (isDefaultName(device.entry.id, device.id) ? entryName(device.entry) : device.id));
});
const pageOf = ({ entry: { kind, id: platform }, id }: DeviceAdd): RouteLocationRaw => {
    if (kind === `phone`) {
        return doors.value.some((door) => door.phone === id) ? phoneRoute(id) : capabilityRoute(platform, { edit: id });
    }
    const row = rows.find((machine) => machine.environments.some(({ device }) => (device.card ?? device.hostId) === id));
    return row === undefined ? boardRoute() : deviceRoute(row.key);
};
const openAdded = (): void => {
    const device = added.value;
    open.value = false;
    if (device !== undefined) {
        void router.push(pageOf(device));
    }
};
</script>

<template>
    <Modal v-model:open="open" size="lg" :header="header">
        <template v-if="step === `pair` && entry" #icon><BrandMark :size="36" :name="entryName(entry)" v-bind="entryMark(entry)" /></template>

        <div class="flex flex-col gap-5">
            <Notice v-if="error" :of="error" />

            <template v-if="step === `kind`">
                <!-- On a phone the device in the reader's hand comes before one across the room. -->
                <RowGroup v-if="mobile">
                    <RouterLink :to="here(page.phones(`connect`))" class="block">
                        <Row interactive chevron icon="mobile" :title="t(`phoneRules.connect.title`)" />
                    </RouterLink>
                </RowGroup>
                <DeviceKindTiles v-if="kinds.length > 0" :kinds="kinds" @pick="(kind) => void adding.pick(kind)" />
                <p v-else :class="ui.emptyState()">
                    {{ t(`sandbox.addDevice.noKinds`) }}
                    <RouterLink :to="here(page.sandboxSettings(`extensions`))" :class="ui.textButton({ inline: true })">{{
                        t(`sandbox.addDevice.openExtensions`)
                    }}</RouterLink>
                </p>
            </template>

            <template v-else-if="step === `pair` && draft">
                <PhoneConnectDialog
                    v-if="draft.entry.kind === `phone`"
                    :id="draft.id"
                    :key="draft.id"
                    bare
                    :visible="ready"
                    :install="install"
                    :platform="draft.entry.id"
                    :grants="grants"
                    @handed="adding.handed"
                />
                <HostConnectDialog
                    v-else
                    :id="draft.id"
                    :key="draft.id"
                    bare
                    :visible="ready"
                    :platform="draft.entry.id"
                    :grants="grants"
                    @handed="adding.handed"
                >
                    <template #access>
                        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                            <span class="text-xs text-muted">{{ t(`capabilities.words.agentMay`) }}</span>
                            <SegmentedControl v-model="access" :options="accessChoices" size="xs" :aria-label="t(`capabilities.words.agentMay`)" />
                        </div>
                        <GrantChips :chips="grants" />
                    </template>
                </HostConnectDialog>
            </template>

            <template v-else-if="added && entry">
                <div class="flex items-center gap-4 py-2" role="status" data-device-added>
                    <StateMark size="md" tone="success"><BrandMark :size="48" :name="addedName" v-bind="entryMark(entry)" /></StateMark>
                    <div class="flex min-w-0 flex-col">
                        <p class="truncate text-base font-semibold text-content">{{ addedName }}</p>
                        <p class="text-sm text-muted">{{ askedAgain ? t(`sandbox.addDevice.onlyLooks`) : t(`sandbox.addDevice.canWork`) }}</p>
                    </div>
                </div>
                <div v-if="askedAgain" class="flex flex-col gap-2" data-device-access>
                    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                        <span class="text-xs text-muted">{{ t(`capabilities.words.agentMay`) }}</span>
                        <SegmentedControl v-model="access" :options="accessChoices" size="xs" :aria-label="t(`capabilities.words.agentMay`)" />
                    </div>
                    <GrantChips :chips="grants" />
                </div>
            </template>
        </div>

        <template v-if="step !== `kind`" #footer>
            <template v-if="step === `pair`">
                <button type="button" :class="ui.textButton({ tone: `quiet` }, `mr-auto`)" @click="adding.back()">
                    <Icon name="arrow-left" />
                    {{ t(`ui.action.back`) }}
                </button>
                <!-- Once the command is on its way, leaving gives nothing up: the computer is waited for either way. -->
                <Button tier="quiet" :label="taken ? t(`ui.action.close`) : t(`ui.action.cancel`)" @click="open = false" />
            </template>
            <template v-else>
                <Button tier="quiet" :label="t(`sandbox.addDevice.another`)" @click="adding.start()" />
                <Button tier="accent" :label="t(`sandbox.addDevice.open`, { name: addedName })" @click="openAdded" />
            </template>
        </template>
    </Modal>
</template>
