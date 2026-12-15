<script setup lang="ts">
import { Button, ConfirmDialog, Icon, Row, RowGroup, RowNote, SandboxLogo, toneInk } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { formatBinaryBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import {
    type BackupRow,
    backupRows,
    backupWarnings,
    dailyCost,
    dailyWords,
    RUN_WAITING,
    stateIn,
    standingWords,
    warningWords,
} from "../../../../models/sandbox/devices/backups/deviceBackups";
import { BACKUPS_ANCHOR } from "../../../../models/sandbox/devices/deviceLinks";
import { type MachineRow, slugOfDaemonUrl } from "../../../../models/sandbox/devices/deviceRows";
import DeviceOpFailure from "../runners/DeviceOpFailure.vue";
import BackupRunNote from "./BackupRunNote.vue";
import BackupToFolderDialog from "./BackupToFolderDialog.vue";
import RecoveryKitDialog from "./RecoveryKitDialog.vue";
import RestoreDialog from "./RestoreDialog.vue";
import RunStateLine from "./RunStateLine.vue";
import { useDeviceBackups } from "./useDeviceBackups";

// A COMPUTER'S BACKUPS, ON ITS PAGE (2026-12-15): what a reader brings here before wiping the computer, answered in the
// order they bring it. Backups are optional and cost disk, so nothing here asks for them: the one warning is a daily round
// the owner turned on that has let a backup go days old. Then the daily round's switch, saying what it takes on this
// disk or would; then each sandbox with its newest backup, when, how big here and where, and with `backup-delete` a way
// to give that space back. The three acts of a reinstall are in the header: everything onto a drive, the keys into a kit
// kept elsewhere, and on the fresh computer, everything back. Drawn only where the computer's agent backs up
// (`backup-drive`); restoring needs `restore-create` as well. Linked to as `#backups` from a sandbox's Overview.

const t = useT();

const { machine, readAt } = defineProps<{
    machine: MachineRow;
    /** When the reading landed; every backup's age is judged as of then, as the rest of the page is. */
    readAt: number;
}>();

const backups = useDeviceBackups(() => machine);
const door = backups.door;
const rows = computed<readonly BackupRow[]>(() => (door.value === undefined ? [] : backupRows(door.value, readAt)));
const warnings = computed(() => backupWarnings(rows.value, backups.daily.value));

// One run at a time on one computer: a backup and a restore both hold its engine for minutes to hours.
const busy = computed(() => backups.backups.busy.value || backups.restores.busy.value);
const offline = computed(() => door.value?.online !== true);

// Each row's picture: the logo this account gave the sandbox, by the slug its address carries.
const { sandboxes: account } = useSandbox();
const logoOf = (slug: string): string | null | undefined => account.value.find((sandbox) => slugOfDaemonUrl(sandbox.daemonUrl) === slug)?.image;

const said = computed(() => new Map(rows.value.map((row) => [row.slug, standingWords(row.standing, readAt, backups.daily.value)])));
const saidOf = (slug: string) => said.value.get(slug) ?? standingWords({ kind: `unknown` }, readAt, backups.daily.value);

// What the round takes on this disk, or would: the switch's own line.
const dailyLine = computed(() => dailyWords(backups.daily.value, dailyCost(rows.value, backups.daily.value)));

// The daily round's switch: said as pressed until the computer's reading agrees (useDeviceBackups.ts).
const dailyFailure = shallowRef<ReturnType<typeof noticeFrom> | undefined>(undefined);
const dailyBusy = ref(false);
const toggleDaily = async (on: boolean): Promise<void> => {
    if (dailyBusy.value) {
        return;
    }
    dailyBusy.value = true;
    dailyFailure.value = undefined;
    try {
        await backups.setDaily(on);
    } catch (error) {
        dailyFailure.value = noticeFrom(error, t(`sandbox.deviceBackups.daily.failed`, { name: machine.label }));
    } finally {
        dailyBusy.value = false;
    }
};

const asking = ref<`backup` | `kit` | `restore` | undefined>(undefined);
const dialog = (which: `backup` | `kit` | `restore`) =>
    computed({
        get: () => asking.value === which,
        set: (open: boolean) => {
            asking.value = open ? which : undefined;
        },
    });
const backupOpen = dialog(`backup`);
const kitOpen = dialog(`kit`);
const restoreOpen = dialog(`restore`);
const kitSaved = ref<string | undefined>(undefined);

// A sandbox's backup on this disk deleted, asked first with the space it gives back; its row then reads again.
const deleting = ref<BackupRow | undefined>(undefined);
const deletingBusy = ref(false);
const deleteFailure = shallowRef<{ slug: string; notice: ReturnType<typeof noticeFrom> } | undefined>(undefined);
const deleted = ref<string | undefined>(undefined);
const canDelete = (row: BackupRow): boolean => door.value?.deletes === true && row.bytes !== undefined;
const confirmDelete = async (): Promise<void> => {
    const row = deleting.value;
    if (row === undefined || deletingBusy.value) {
        return;
    }
    deletingBusy.value = true;
    deleteFailure.value = undefined;
    deleted.value = undefined;
    try {
        const answer = await backups.deleteHere(row.slug);
        if (answer.result === `deleted`) {
            deleted.value = t(`sandbox.deviceBackups.delete.done`, { name: row.name, size: formatBinaryBytes(answer.bytes) });
        }
    } catch (error) {
        deleteFailure.value = { slug: row.slug, notice: noticeFrom(error, t(`sandbox.deviceBackups.delete.failed`, { name: row.name })) };
    } finally {
        deletingBusy.value = false;
        deleting.value = undefined;
    }
};

const startBackup = (folder: string): void => backups.toFolder(folder, rows.value.map((row) => ({ slug: row.slug, name: row.name })));

// A backup's rows say their own part while it runs and once it has ended, until it is put away.
const backupRun = computed(() => backups.backups.progress.value);
const backupRunning = computed(() => backups.backups.busy.value);
const rowState = (slug: string) => {
    const run = backupRun.value;
    return run === undefined || !run.order.includes(slug) ? undefined : stateIn(run, slug);
};

// Arrived at from a sandbox's Overview (`#backups`): the section is drawn once the devices have been read, after the
// router has already looked for it, so it brings itself into view.
const route = useRoute();
const section = useTemplateRef<HTMLElement>(`section`);
onMounted(async () => {
    if (route.hash === `#${BACKUPS_ANCHOR}`) {
        await nextTick();
        section.value?.scrollIntoView({ block: `start`, behavior: `smooth` });
    }
});
</script>

<template>
    <div v-if="door" :id="BACKUPS_ANCHOR" ref="section" class="scroll-mt-4">
        <RowGroup :label="t(`sandbox.deviceBackups.heading`)">
            <template #actions>
                <div class="flex flex-wrap items-center justify-end gap-1">
                    <Button
                        size="small"
                        tier="boring"
                        :label="t(`sandbox.deviceBackups.toFolder.open`)"
                        :disabled="offline || busy || rows.length === 0"
                        @click="asking = `backup`"
                    >
                        <template #icon><Icon name="download" /></template>
                    </Button>
                    <Button size="small" tier="boring" :label="t(`sandbox.deviceBackups.kit.open`)" :disabled="offline" @click="asking = `kit`">
                        <template #icon><Icon name="key" /></template>
                    </Button>
                    <Button
                        v-if="door.restore"
                        size="small"
                        tier="boring"
                        :label="t(`sandbox.deviceBackups.restore.open`)"
                        :disabled="offline || busy"
                        @click="asking = `restore`"
                    >
                        <template #icon><Icon name="undo" /></template>
                    </Button>
                </div>
            </template>

            <!-- A daily round that is on and has missed days, first. -->
            <RowNote v-for="warning in warnings" :key="warning.kind" icon="exclamation-triangle" tone="warning">{{ warningWords(warning) }}</RowNote>
            <RowNote v-if="offline" icon="link-broken">{{ t(`sandbox.deviceBackups.offline`, { name: machine.label }) }}</RowNote>

            <RowNote v-if="backups.backups.operation.value" variant="block">
                <BackupRunNote :view="backups.backups" kind="backup" @dismiss="backups.backups.dismiss()" />
            </RowNote>
            <RowNote v-if="backups.restores.operation.value" variant="block">
                <BackupRunNote :view="backups.restores" kind="restore" @dismiss="backups.restores.dismiss()" />
            </RowNote>
            <RowNote v-if="kitSaved" icon="check-circle" tone="success">{{ t(`sandbox.deviceBackups.kit.saved`, { file: kitSaved }) }}</RowNote>
            <RowNote v-if="deleted" icon="check-circle" tone="success">{{ deleted }}</RowNote>

            <Row as="label" :title="t(`sandbox.deviceBackups.daily.title`)" :description="dailyLine">
                <template #control>
                    <ToggleSwitch
                        :model-value="backups.daily.value === true"
                        :disabled="offline || dailyBusy || backups.daily.value === undefined"
                        :aria-label="t(`sandbox.deviceBackups.daily.title`)"
                        @update:model-value="(on: boolean) => void toggleDaily(on)"
                    />
                </template>
                <template v-if="dailyFailure" #below>
                    <DeviceOpFailure :of="dailyFailure" :machine="machine.label" />
                </template>
            </Row>

            <Row v-for="row in rows" :key="row.slug" :title="row.name">
                <template #lead="{ mark }">
                    <SandboxLogo :image="logoOf(row.slug)" :name="row.name" :size="mark" />
                </template>
                <template #description>
                    <span class="flex min-w-0 items-baseline gap-1.5">
                        <span class="shrink-0" :class="saidOf(row.slug).warn ? toneInk(`warning`) : ``">{{ saidOf(row.slug).when }}</span>
                        <template v-if="row.bytes !== undefined">
                            <span aria-hidden="true">·</span>
                            <span class="shrink-0 tabular-nums">{{ formatBinaryBytes(row.bytes) }}</span>
                        </template>
                        <template v-if="saidOf(row.slug).where">
                            <span aria-hidden="true">·</span>
                            <span class="min-w-0 truncate font-mono" :title="saidOf(row.slug).where">{{ saidOf(row.slug).where }}</span>
                        </template>
                    </span>
                </template>
                <template v-if="canDelete(row)" #control>
                    <Button
                        size="small"
                        tier="quiet"
                        tone="danger"
                        :label="t(`ui.action.delete`)"
                        :disabled="offline || busy || deletingBusy"
                        @click="deleting = row"
                    />
                </template>
                <template v-if="rowState(row.slug) || deleteFailure?.slug === row.slug" #below>
                    <RunStateLine v-if="rowState(row.slug)" :state="rowState(row.slug) ?? RUN_WAITING" :running="backupRunning" />
                    <DeviceOpFailure v-if="deleteFailure?.slug === row.slug" :of="deleteFailure.notice" :machine="machine.label" />
                </template>
            </Row>
            <RowNote v-if="rows.length === 0" variant="empty">{{ t(`sandbox.deviceBackups.empty`, { name: machine.label }) }}</RowNote>
        </RowGroup>

        <BackupToFolderDialog v-model:open="backupOpen" :door="door" :name="machine.label" :count="rows.length" :seed="backups.lastFolder.value" @start="startBackup" />
        <ConfirmDialog
            :open="deleting !== undefined"
            :header="t(`sandbox.deviceBackups.delete.header`, { name: deleting?.name ?? `` })"
            :description="t(`sandbox.deviceBackups.delete.detail`, { size: formatBinaryBytes(deleting?.bytes), machine: machine.label })"
            :confirm-label="t(`ui.action.delete`)"
            confirm-icon="trash"
            :loading="deletingBusy"
            @cancel="deleting = undefined"
            @confirm="confirmDelete"
        />
        <RecoveryKitDialog v-model:open="kitOpen" :name="machine.label" :save="backups.saveKit" @saved="(file) => (kitSaved = file)" />
        <RestoreDialog
            v-if="door.restore"
            v-model:open="restoreOpen"
            :door="door"
            :name="machine.label"
            :seed="backups.lastFolder.value"
            :read="backups.inFolder"
            :open-kit="backups.openKit"
            @start="backups.restore"
        />
    </div>
</template>
