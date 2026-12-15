<!-- THE INSPECTOR ON A SANDBOX, or on the several picked for a batch: each one's card (the kit's DeviceDetail, the one the
     desktop app's manager window draws), with this page's verbs, its folder's and ports' fixes, its network fence and its
     newest backup on it, and while sandboxes are being picked, the bar that acts on all of them. Every press here acts on
     this one computer through the page's ops, so the one-op-at-a-time rule is the page's (runners/deviceOps.ts). -->
<script setup lang="ts">
import { deviceEnvironment } from "@intentic/sandbox-contract/schemas/devices";
import { DEVICE_FEATURE_SLEEP, deviceSupports, HOST_NATIVE_ENVIRONMENT } from "@intentic/sandbox-contract/schemas/hosts";
import { BrandMark, Button, DeviceDetail, type DeviceSandboxGroup, Icon, isUntitled, SandboxLogo, type SandboxMenuVerb, SandboxVerbs, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import Checkbox from "primevue/checkbox";
import { computed } from "vue";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { startAgent } from "../../../../models/fleet/agentActions";
import { backupDoorOf, backupRows, standingWords } from "../../../../models/sandbox/devices/backups/deviceBackups";
import { osMark } from "../../../../models/sandbox/devices/deviceFacts";
import {
    clearable,
    commandable,
    type DeviceRow,
    fixable,
    folderOwner,
    type MachineRow,
    manageable,
    notOnAccount,
    removableHere,
    slugOfDaemonUrl,
} from "../../../../models/sandbox/devices/deviceRows";
import FenceFact from "../../fence/FenceFact.vue";
import MoveToRow from "../../placement/MoveToRow.vue";
import type { useMoveTo } from "../../placement/useMoveTo";
import SandboxBatchBar from "../batch/SandboxBatchBar.vue";
import type { SandboxSelection } from "../batch/sandboxSelection";
import { environmentTitle } from "../machineEnvironments";
import { rollbackChoices } from "../rollbackChoices";
import DeviceOpFailure from "../runners/DeviceOpFailure.vue";
import DeviceOpOutcome from "../runners/DeviceOpOutcome.vue";
import DeviceUpdateProgress from "../runners/DeviceUpdateProgress.vue";
import DeviceVerbLog from "../runners/DeviceVerbLog.vue";
import type { DeviceOps } from "../runners/deviceOps";
import { verbStartedAt } from "../runners/deviceOpKeys";
import { type ConflictAsk, conflictAsk } from "../sync/conflictAsk";
import { pairingVerbs } from "../sync/pairingVerbs";
import SandboxSyncToggles from "../sync/SandboxSyncToggles.vue";

const t = useT();

const { machine, groups, manager, ops, selection, picking, readAt, canShip, moveTo } = defineProps<{
    machine: MachineRow;
    /** The cards to draw: the one sandbox open, or the ones picked. */
    groups: readonly DeviceSandboxGroup[];
    /** The door container verbs go through. */
    manager: DeviceRow | undefined;
    ops: DeviceOps;
    selection: SandboxSelection;
    /** Sandboxes are being picked for a batch: the bar, and a tick box on each card. */
    picking: boolean;
    readAt: number;
    canShip: boolean;
    moveTo: ReturnType<typeof useMoveTo>;
}>();

const emit = defineEmits<{ stopPicking: []; refetch: [] }>();

const many = computed(() => machine.environments.length > 1);

// The kit's card takes the machine's three lists; the groups are already made, so each hands back its own parts.
const pairings = computed(() => groups.flatMap((group) => (group.folder === undefined ? [] : [group.folder])));
const ports = computed(() => groups.flatMap((group) => group.ports));
const sandboxes = computed(() => groups.flatMap((group) => (group.sandbox === undefined ? [] : [group.sandbox])));

// Each card's picture: the logo this account gave the sandbox, matched by slug as its name is (withSandboxNames).
const { sandboxes: account } = useSandbox();
const logoOf = (group: DeviceSandboxGroup): string | null | undefined =>
    group.sandbox === undefined ? undefined : account.value.find((sandbox) => slugOfDaemonUrl(sandbox.daemonUrl) === group.sandbox?.slug)?.image;

// The environment whose agent holds a group's folder: the door its file-sync buttons go through.
const ownerOf = (group: DeviceSandboxGroup): DeviceRow | undefined => folderOwner(machine, group);

const conflictTurn = (row: DeviceRow, group: DeviceSandboxGroup): ConflictAsk =>
    conflictAsk({
        machine: row.device.label,
        // Guarded by `fixable`, which already requires this device to have a host id, and so a card.
        card: row.device.card ?? ``,
        environment: deviceEnvironment(row.device) ?? HOST_NATIVE_ENVIRONMENT,
        localDir: group.folder?.localDir,
        conflicts: group.folder?.conflicts ?? 0,
        conflictedPaths: group.folder?.conflictedPaths ?? [],
    });

// The card's ⋯ beyond the container's verbs: "Move to…" (../../placement/useMoveTo.ts), then the file sync's.
const rowVerbs = (group: DeviceSandboxGroup): SandboxMenuVerb[] => [...moveTo.menuVerb(group.sandbox?.slug), ...pairingVerbs(machine, ops, group)];

// Its newest backup on this computer, said among its facts rather than in a second list of the same sandboxes.
const door = computed(() => backupDoorOf(machine));
const backups = computed(() => (door.value === undefined ? [] : backupRows(door.value, readAt)));
const backupOf = (group: DeviceSandboxGroup) => {
    const row = backups.value.find((entry) => entry.slug === group.sandbox?.slug);
    return row === undefined ? undefined : standingWords(row.standing, readAt, door.value?.device.facts?.sandboxBackups);
};
</script>

<template>
    <div class="flex min-w-0 flex-col gap-2">
        <SandboxBatchBar v-if="picking && selection.selectable.value" :selection="selection" :ops="ops" @cancel="emit(`stopPicking`)" />
        <p v-if="picking && groups.length === 0" class="px-1 text-xs text-muted">{{ t(`sandbox.machineMap.pickOnMap`) }}</p>

        <!-- A run's one answer belongs to the list, not to a row: the rows it was about may be the ones that just left. -->
        <div v-if="ops.failure.value?.key === ops.listKey" class="mb-2">
            <DeviceOpFailure :of="ops.failure.value.notice" :machine="machine.label" />
        </div>
        <p v-else-if="ops.outcome.value?.key === ops.listKey" class="mb-2 flex items-center gap-1.5 text-xs text-muted" role="status">
            <Icon name="check-circle" class="shrink-0 text-success" aria-hidden="true" />{{ ops.outcome.value.message }}
        </p>

        <DeviceDetail
            v-if="groups.length > 0"
            :pairings="pairings"
            :ports="ports"
            :sandboxes="sandboxes"
            :banded="false"
            :busy="ops.workingIds.value"
            :selected="selection.chosenIds.value"
        >
            <template #lead="{ group }">
                <SandboxLogo :image="logoOf(group)" :name="isUntitled(group) ? undefined : group.title" :size="logoOf(group) ? 32 : 18" />
            </template>
            <!-- Dead rather than absent on a row that can't go in a batch: the reason is the one thing somebody who ticked it wants. -->
            <template v-if="picking && selection.selectable.value" #select="{ group }">
                <Checkbox
                    :model-value="selection.picked.value.has(group.sandboxId)"
                    :binary="true"
                    size="small"
                    :disabled="selection.unpickable(group) !== undefined || ops.working.value"
                    :aria-label="group.title"
                    :class="selection.unpickable(group) !== undefined ? `opacity-40` : undefined"
                    v-tooltip.top="selection.unpickable(group)"
                    @update:model-value="(on: boolean) => selection.pick(group, on)"
                />
            </template>
            <!-- The one card on this page that can close the page, said beside the name rather than only in the confirmation. -->
            <template #badges="{ group }">
                <span v-if="ops.selfGroup(group)" class="shrink-0 text-2xs text-info" v-tooltip.top="t(`sandbox.words.youreHere`)">{{
                    t(`sandbox.devicePage.thisSandbox`)
                }}</span>
                <!-- Why a card is titled by a folder rather than a name: its sandbox is gone, or another account's. -->
                <span
                    v-else-if="notOnAccount(group, account)"
                    class="shrink-0 text-2xs text-subtle"
                    v-tooltip.top="{ title: t(`sandbox.devicePage.notOnAccountTitle`), note: t(`sandbox.devicePage.notOnAccountTip`) }"
                    >{{ t(`sandbox.devicePage.notOnAccount`) }}</span
                >
            </template>
            <!-- One quiet ⋯ per card, the kit's own menu, so this page and the desktop app's manager window offer the same verbs. -->
            <template #actions="{ group }">
                <SandboxVerbs
                    v-if="manager && manageable(manager.device, group)"
                    :compact="true"
                    :running="group.sandbox?.running === true"
                    :disabled="ops.working.value"
                    :logs-open="ops.logShown(group)"
                    :rollback-choices="rollbackChoices(manager.device.facts, group.sandbox)"
                    :sleeps="deviceSupports(manager.device.facts, DEVICE_FEATURE_SLEEP) && !ops.selfGroup(group)"
                    :extra="rowVerbs(group)"
                    @act="(verb) => ops.act(group, verb)"
                    @rollback-to="(choice) => ops.act(group, `rollback`, choice)"
                />
                <SandboxVerbs
                    v-else-if="removableHere(machine, group) || pairingVerbs(machine, ops, group).length > 0"
                    :compact="true"
                    :container="false"
                    :running="false"
                    :disabled="ops.working.value"
                    :extra="pairingVerbs(machine, ops, group)"
                    :removable="removableHere(machine, group)"
                    @act="(verb) => ops.act(group, verb)"
                />
            </template>
            <!-- Which side of a many-sided machine holds the folder, as its mark ahead of the path. -->
            <template #where="{ group }">
                <span v-if="many && ownerOf(group)" class="inline-flex shrink-0 items-center" v-tooltip.top="environmentTitle(ownerOf(group)!)">
                    <BrandMark
                        :size="12"
                        :name="environmentTitle(ownerOf(group)!)"
                        :icon="osMark(ownerOf(group)!.device).icon"
                        :tint="osMark(ownerOf(group)!.device).tint"
                        :plain="true"
                    />
                </span>
            </template>
            <!-- What settles a conflict, at the foot of the block that explains it. -->
            <template #conflicts="{ group }">
                <Button
                    v-if="ownerOf(group) && clearable(ownerOf(group)!.device, group)"
                    size="small"
                    tier="boring"
                    :label="t(`sandbox.devicePage.clearBuildOutput`)"
                    :loading="ops.syncRunning(ops.rowKey(group), `sync-clean`)"
                    :disabled="ops.working.value"
                    v-tooltip.top="{ title: t(`sandbox.devicePage.unblockDeletions`), note: t(`sandbox.devicePage.syncedFilesUntouched`) }"
                    @click="void ops.runSync(ownerOf(group)!, ops.rowKey(group), group.sandboxId, `sync-clean`)"
                >
                    <template #icon><Icon name="eraser" /></template>
                </Button>
                <Button
                    v-if="ownerOf(group) && fixable(ownerOf(group)!.device, group)"
                    size="small"
                    tier="boring"
                    :label="t(`sandbox.devicePage.fixAgent`)"
                    :disabled="ops.working.value"
                    v-tooltip.top="conflictTurn(ownerOf(group)!, group).hint"
                    @click="startAgent(conflictTurn(ownerOf(group)!, group).prompt)"
                >
                    <template #icon><Icon name="sparkles" /></template>
                </Button>
            </template>
            <!-- Nothing synced here yet: the folder field and the two ways to start, for this sandbox alone. -->
            <template #sync="{ group }">
                <SandboxSyncToggles v-if="ops.selfGroup(group)" :machine="machine" :group="group" :ops="ops" />
            </template>
            <!-- ONE PORT'S OWN SWITCH, for a number something else here holds, and one already set aside. -->
            <template #port="{ group, port }">
                <Button
                    v-if="port.state !== `mirrored` && ownerOf(group) && commandable(ownerOf(group)!.device, group)"
                    size="small"
                    tier="quiet"
                    :label="port.state === `ignored` ? t(`sandbox.devicePage.mirrorPortAgain`) : t(`sandbox.devicePage.dontMirrorPort`)"
                    :loading="ops.syncRunning(ops.rowKey(group), `mirror-ignore`, port.port)"
                    :disabled="ops.working.value"
                    v-tooltip.top="
                        port.state === `ignored`
                            ? { title: t(`sandbox.devicePage.backOnLocalhost`), note: t(`sandbox.devicePage.ifPortFree`) }
                            : { title: t(`sandbox.words.offLocalhost`), note: t(`sandbox.devicePage.otherPortsStayMirrored`) }
                    "
                    @click="
                        void ops.runSync(ownerOf(group)!, ops.rowKey(group), group.sandboxId, port.state === `ignored` ? `mirror-unignore` : `mirror-ignore`, {
                            port: port.port,
                        })
                    "
                />
            </template>
            <template #fact="{ group, row, label }">
                <FenceFact :machine="machine" :group="group" :editable="canShip" :row-class="row" :label-class="label" @saved="emit(`refetch`)" />
                <div v-if="backupOf(group)" :class="row">
                    <span :class="label">{{ t(`sandbox.machineMap.backup`) }}</span>
                    <span class="min-w-0 flex-1 truncate text-xs" :class="backupOf(group)?.warn ? toneInk(`warning`) : `text-muted`">
                        {{ backupOf(group)?.when }}
                        <span v-if="backupOf(group)?.where" class="font-mono text-2xs text-subtle" :title="backupOf(group)?.where"> · {{ backupOf(group)?.where }}</span>
                    </span>
                </div>
            </template>
            <!-- The machine's own output, visible while a card works and afterward for as long as its log is being read. -->
            <template #footer="{ group }">
                <MoveToRow :move-to="moveTo" :slug="group.sandbox?.slug" />
                <DeviceUpdateProgress
                    v-if="ops.stagedRun(group)"
                    :run="ops.stagedRun(group)!"
                    :name="group.title"
                    :machine="machine.label"
                    :self="ops.selfGroup(group)"
                    :outcome="ops.outcome.value?.key === ops.rowKey(group) ? ops.outcome.value.message : undefined"
                    @dismiss="ops.dismissStaged(group)"
                />
                <DeviceVerbLog
                    v-else-if="(ops.verbRunning(group) && ops.batchProgress.value === undefined) || ops.logShown(group)"
                    :lines="ops.lines(group)"
                    :running="ops.verbRunning(group)"
                    :started-at="verbStartedAt(machine.key, group)"
                />
                <DeviceOpFailure
                    v-if="ops.failure.value?.key === ops.rowKey(group)"
                    :of="ops.failure.value.notice"
                    :command="ops.failure.value.command"
                    :machine="machine.label"
                />
                <DeviceOpOutcome v-else-if="ops.outcome.value?.key === ops.rowKey(group) && !ops.stagedRun(group)" v-bind="ops.outcome.value" />
            </template>
        </DeviceDetail>
    </div>
</template>
