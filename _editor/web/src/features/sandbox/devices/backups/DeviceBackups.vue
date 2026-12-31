<script setup lang="ts">
import {
    Button,
    ConfirmDialog,
    ContextMenu,
    Icon,
    Row,
    RowNote,
    SandboxLogo,
    ToggleSwitch,
    toneInk,
    ui,
    useDevice,
} from "@intentic/ui";
import { formatBinaryBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onMounted, ref, useTemplateRef } from "vue";
import { useRoute } from "vue-router";
import type { MenuItem } from "primevue/menuitem";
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
import { keptCount, rowTrouble, troubleWords } from "../../../../models/sandbox/devices/backups/backupGenerations";
import { BACKUPS_ANCHOR } from "../../../../models/sandbox/devices/deviceLinks";
import { type MachineRow, slugOfDaemonUrl } from "../../../../models/sandbox/devices/deviceRows";
import PartGroup from "../PartGroup.vue";
import DeviceOpFailure from "../runners/DeviceOpFailure.vue";
import BackupRunNote from "./BackupRunNote.vue";
import BackupToFolderDialog from "./BackupToFolderDialog.vue";
import OutsideCopyRow from "./OutsideCopyRow.vue";
import RecoveryKitDialog from "./RecoveryKitDialog.vue";
import RestoreDialog from "./RestoreDialog.vue";
import RunStateLine from "./RunStateLine.vue";
import SandboxBackupsDialog from "./SandboxBackupsDialog.vue";
import { useDeviceBackups } from "./useDeviceBackups";

// A COMPUTER'S BACKUPS, ON ITS PAGE (2026-12-15): what a reader brings here before wiping the computer, answered in the
// order they bring it. Backups are optional and cost disk, so nothing here asks for them: the one warning is a daily round
// the owner turned on that has let a backup go days old. Then the daily round's switch, saying what it takes on this
// disk or would; with `backup-generations` the copy outside the computer (OutsideCopyRow.vue); then each sandbox with its
// newest backup and how many are kept, opening its own backups: the looks at them, each by date, and the restore
// (SandboxBackupsDialog.vue). From an older agent the row says where the one it keeps is, with `backup-delete` a way to
// give that space back. The three acts of a reinstall are in the header: everything onto a drive, the keys into a kit
// kept elsewhere, and on the fresh computer, everything back. Drawn only where the computer's agent backs up
// (`backup-drive`); restoring needs `restore-create` as well. Linked to as `#backups` from a sandbox's Overview.

const t = useT();
const { mobile } = useDevice();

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
const { sandboxes: account, daemonUrl } = useSandbox();
const logoOf = (slug: string): string | null | undefined => account.value.find((sandbox) => slugOfDaemonUrl(sandbox.daemonUrl) === slug)?.image;

const said = computed(() => new Map(rows.value.map((row) => [row.slug, standingWords(row.standing, readAt, backups.daily.value)])));
const saidOf = (slug: string) => said.value.get(slug) ?? standingWords({ kind: `unknown` }, readAt, backups.daily.value);

// What the round takes on this disk, or would: the switch's own line.
const dailyLine = computed(() => dailyWords(backups.daily.value, dailyCost(rows.value, backups.daily.value), door.value?.generations === true));

// One sandbox's own backups, open: the row as the newest reading has it, so a look or a yes shows in the box that asked.
const showing = ref<string | undefined>(undefined);
const shown = computed(() => rows.value.find((row) => row.slug === showing.value));
const showOpen = ref(false);
const show = (row: BackupRow): void => {
    showing.value = row.slug;
    showOpen.value = true;
};
const ownSlug = computed(() => slugOfDaemonUrl(daemonUrl.value));
const troubleOf = (row: BackupRow): string | undefined => {
    const trouble = rowTrouble(row);
    return trouble === undefined ? undefined : troubleWords(trouble, machine.label, readAt);
};

// The daily round's switch: said as pressed until the computer's reading agrees, its press and refusal the computer's
// run rather than this page's (useDeviceBackups.ts).
const dailyFailure = computed(() => backups.dailyRun.failure.value);
const dailyBusy = computed(() => backups.dailyRun.busy.value);
const toggleDaily = (on: boolean): void => void backups.setDaily(on);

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
// A phone's header is the heading and its ⋯, which holds all three.
const menu = ref<InstanceType<typeof ContextMenu>>();
const menuItems = computed<MenuItem[]>(() => [
    {
        label: t(`sandbox.deviceBackups.toFolder.open`),
        icon: `download`,
        disabled: offline.value || busy.value || rows.value.length === 0,
        command: () => (asking.value = `backup`),
    },
    { label: t(`sandbox.deviceBackups.kit.open`), icon: `key`, disabled: offline.value, command: () => (asking.value = `kit`) },
    ...(door.value?.restore === true
        ? [
              {
                  label: t(`sandbox.deviceBackups.restore.open`),
                  icon: `undo`,
                  disabled: offline.value || busy.value,
                  command: () => (asking.value = `restore`),
              },
          ]
        : []),
]);
const kitSaved = ref<string | undefined>(undefined);

// A sandbox's backup on this disk deleted, asked first with the space it gives back; its row then reads again. The
// question is this page's, the delete the computer's run: what it gave back, or why not, is said wherever it is read.
const deleting = ref<BackupRow | undefined>(undefined);
const deletingBusy = computed(() => backups.deletes.busy.value);
const deleteFailure = computed(() => backups.deletes.failure.value);
const deleted = computed(() => backups.deletes.said.value);
const canDelete = (row: BackupRow): boolean => door.value?.deletes === true && row.bytes !== undefined;
const deleteDetail = computed(() => {
    const words = { size: formatBinaryBytes(deleting.value?.bytes), machine: machine.label };
    const count = keptCount(deleting.value?.backups);
    return count === undefined ? t(`sandbox.deviceBackups.delete.detail`, words) : t(`sandbox.deviceBackups.delete.severalDetail`, { ...words, count });
});
const confirmDelete = async (): Promise<void> => {
    const row = deleting.value;
    if (row === undefined || deletingBusy.value) {
        return;
    }
    await backups.deleteHere({ slug: row.slug, name: row.name });
    deleting.value = undefined;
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
        <PartGroup :label="t(`sandbox.deviceBackups.heading`)" :machine="machine.label">
            <template #actions>
                <div class="flex flex-wrap items-center justify-end gap-1">
                    <Button
                        v-if="!mobile"
                        size="small"
                        tier="boring"
                        :label="t(`sandbox.deviceBackups.toFolder.open`)"
                        :disabled="offline || busy || rows.length === 0"
                        @click="asking = `backup`"
                    >
                        <template #icon><Icon name="download" /></template>
                    </Button>
                    <button
                        v-if="mobile"
                        type="button"
                        :class="ui.iconButton({ size: `lg` })"
                        :aria-label="t(`ui.action.moreActions`)"
                        aria-haspopup="menu"
                        @click="(event) => menu?.show(event)"
                    >
                        <Icon name="ellipsis" class="text-base" />
                    </button>
                    <Button
                        v-if="!mobile"
                        size="small"
                        tier="boring"
                        :label="t(`sandbox.deviceBackups.kit.open`)"
                        :disabled="offline"
                        @click="asking = `kit`"
                    >
                        <template #icon><Icon name="key" /></template>
                    </Button>
                    <Button
                        v-if="door.restore && !mobile"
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
                <template v-if="door.generations" #hint>{{ t(`sandbox.deviceBackups.daily.severalHint`) }}</template>
                <template v-if="dailyFailure" #below>
                    <DeviceOpFailure :of="dailyFailure" :machine="machine.label" />
                </template>
            </Row>

            <OutsideCopyRow v-if="door.generations && rows.length > 0" :door="door" :name="machine.label" :rows="rows" :now="readAt" :generations="backups.generations" :held="offline || busy" />

            <Row
                v-for="row in rows"
                :key="row.slug"
                :title="row.name"
                :interactive="door.generations"
                :header-button="door.generations"
                :chevron="door.generations"
                indent
                @header-click="show(row)"
                @click="door.generations && show(row)"
            >
                <template #lead="{ mark }">
                    <SandboxLogo :image="logoOf(row.slug)" :name="row.name" :size="mark" />
                </template>
                <template #description>
                    <!-- Where it is, a path to type at that computer, is left out on a phone. -->
                    <span class="flex min-w-0 items-baseline gap-x-1.5" :class="door.generations ? `flex-wrap` : ``">
                        <span class="shrink-0" :class="saidOf(row.slug).warn ? toneInk(`warning`) : ``">{{ saidOf(row.slug).when }}</span>
                        <template v-if="keptCount(row.backups)">
                            <span aria-hidden="true">·</span>
                            <span class="shrink-0 tabular-nums">{{ t(`sandbox.deviceBackups.kept`, { count: keptCount(row.backups) }) }}</span>
                        </template>
                        <template v-if="row.bytes !== undefined">
                            <span aria-hidden="true">·</span>
                            <span class="shrink-0 tabular-nums">{{ formatBinaryBytes(row.bytes) }}</span>
                        </template>
                        <template v-if="saidOf(row.slug).where && !mobile && !door.generations">
                            <span aria-hidden="true">·</span>
                            <span class="min-w-0 truncate font-mono" :title="saidOf(row.slug).where">{{ saidOf(row.slug).where }}</span>
                        </template>
                    </span>
                </template>
                <template v-if="canDelete(row) && !door.generations" #control>
                    <button
                        v-if="mobile"
                        type="button"
                        :class="ui.iconButton({ size: `lg`, tone: `danger` })"
                        :aria-label="`${t(`ui.action.delete`)} · ${row.name}`"
                        :disabled="offline || busy || deletingBusy"
                        @click="deleting = row"
                    >
                        <Icon name="trash" class="text-sm" />
                    </button>
                    <Button
                        v-else
                        size="small"
                        tier="quiet"
                        tone="danger"
                        :label="t(`ui.action.delete`)"
                        :disabled="offline || busy || deletingBusy"
                        @click="deleting = row"
                    />
                </template>
                <template v-if="rowState(row.slug) || deleteFailure?.slug === row.slug || troubleOf(row)" #below>
                    <p v-if="troubleOf(row)" :class="toneInk(`warning`, `text-xs`)">{{ troubleOf(row) }}</p>
                    <RunStateLine v-if="rowState(row.slug)" :state="rowState(row.slug) ?? RUN_WAITING" :running="backupRunning" />
                    <DeviceOpFailure v-if="deleteFailure?.slug === row.slug" :of="deleteFailure.notice" :machine="machine.label" />
                </template>
            </Row>
            <RowNote v-if="rows.length === 0" variant="empty">{{ t(`sandbox.deviceBackups.empty`, { name: machine.label }) }}</RowNote>
        </PartGroup>

        <ContextMenu v-if="mobile" ref="menu" :model="menuItems" :header="t(`sandbox.deviceBackups.heading`)" :min-width="14" />
        <BackupToFolderDialog v-model:open="backupOpen" :door="door" :name="machine.label" :count="rows.length" :seed="backups.lastFolder.value" @start="startBackup" />
        <ConfirmDialog
            :open="deleting !== undefined"
            :header="door.generations ? t(`sandbox.deviceBackups.delete.severalHeader`, { name: deleting?.name ?? `` }) : t(`sandbox.deviceBackups.delete.header`, { name: deleting?.name ?? `` })"
            :description="deleteDetail"
            :confirm-label="t(`ui.action.delete`)"
            confirm-icon="trash"
            :loading="deletingBusy"
            @cancel="deleting = undefined"
            @confirm="confirmDelete"
        />
        <SandboxBackupsDialog
            v-if="shown"
            v-model:open="showOpen"
            :row="shown"
            :door="door"
            :name="machine.label"
            :now="readAt"
            :generations="backups.generations"
            :own="shown.slug === ownSlug"
            :held="offline || busy"
            :removable="canDelete(shown)"
            @remove="deleting = shown"
        />
        <RecoveryKitDialog v-model:open="kitOpen" :name="machine.label" :save="backups.saveKit" @saved="(file) => (kitSaved = file)" />
        <RestoreDialog
            v-if="door.restore"
            v-model:open="restoreOpen"
            :door="door"
            :name="machine.label"
            :seed="backups.lastFolder.value"
            :read="backups.inFolder"
            :dates="door.generations ? backups.generations.inFolder : undefined"
            :open-kit="backups.openKit"
            @start="backups.restore"
        />
    </div>
</template>
