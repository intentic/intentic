<script setup lang="ts">
import { Button, Icon, Row, RowGroup, RowNote, SandboxLogo, toneInk } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import ToggleSwitch from "primevue/toggleswitch";
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import {
    type BackupRow,
    backupRows,
    backupWarnings,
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
// order they bring it. What is not safe yet leads, as warning lines (a sandbox never backed up, the daily round off,
// a backup days old); then the daily round's switch; then each sandbox with its newest backup, when and where. The three
// acts of a reinstall are in the header: everything onto a drive, the keys into a kit kept elsewhere, and on the fresh
// computer, everything back. Drawn only where the computer's agent backs up (`backup-drive`); restoring needs
// `restore-create` as well. Linked to as `#backups` from a sandbox's Overview.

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

const said = computed(() => new Map(rows.value.map((row) => [row.slug, standingWords(row.standing, readAt)])));
const saidOf = (slug: string) => said.value.get(slug) ?? standingWords({ kind: `unknown` }, readAt);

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

            <!-- What is not safe yet, first. -->
            <RowNote v-for="warning in warnings" :key="warning.kind" icon="exclamation-triangle" tone="warning">{{ warningWords(warning) }}</RowNote>
            <RowNote v-if="offline" icon="link-broken">{{ t(`sandbox.deviceBackups.offline`, { name: machine.label }) }}</RowNote>

            <RowNote v-if="backups.backups.operation.value" variant="block">
                <BackupRunNote :view="backups.backups" kind="backup" @dismiss="backups.backups.dismiss()" />
            </RowNote>
            <RowNote v-if="backups.restores.operation.value" variant="block">
                <BackupRunNote :view="backups.restores" kind="restore" @dismiss="backups.restores.dismiss()" />
            </RowNote>
            <RowNote v-if="kitSaved" icon="check-circle" tone="success">{{ t(`sandbox.deviceBackups.kit.saved`, { file: kitSaved }) }}</RowNote>

            <Row
                as="label"
                :title="t(`sandbox.deviceBackups.daily.title`)"
                :description="backups.daily.value === false ? t(`sandbox.deviceBackups.daily.off`) : t(`sandbox.deviceBackups.daily.on`)"
            >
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
                        <template v-if="saidOf(row.slug).where">
                            <span aria-hidden="true">·</span>
                            <span class="min-w-0 truncate font-mono" :title="saidOf(row.slug).where">{{ saidOf(row.slug).where }}</span>
                        </template>
                    </span>
                </template>
                <template v-if="rowState(row.slug)" #below>
                    <RunStateLine :state="rowState(row.slug) ?? RUN_WAITING" :running="backupRunning" />
                </template>
            </Row>
            <RowNote v-if="rows.length === 0" variant="empty">{{ t(`sandbox.deviceBackups.empty`, { name: machine.label }) }}</RowNote>
        </RowGroup>

        <BackupToFolderDialog v-model:open="backupOpen" :door="door" :name="machine.label" :count="rows.length" :seed="backups.lastFolder.value" @start="startBackup" />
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
