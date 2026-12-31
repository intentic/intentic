<script setup lang="ts">
import type { BackupGeneration, DriveBackupFound, RecoveryKitOpened } from "@intentic/sandbox-contract/schemas/device-backups";
import { Button, Checkbox, Icon, LeaveAsk, Modal, Notice, type NoticeModel, Row, RowGroup, RowNote, toneInk, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { formatBinaryBytes, timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, useId, useTemplateRef, watch } from "vue";
import { type BackupDoor, folderExample, PASSPHRASE_MIN } from "../../../../models/sandbox/devices/backups/deviceBackups";
import type { RunEntry } from "./backupRuns";
import DriveDatePick from "./DriveDatePick.vue";

// "RESTORE FROM A FOLDER…" (2026-12-15), the half of a reinstall that happens on the fresh computer: the folder the
// backup went into, what it holds (`sandboxBackups.inFolder`), and the ones chosen made here again as themselves, one
// after another. A backup whose key this computer does not hold yet needs its recovery kit opened first
// (`sandboxBackups.openKit`), offered right under the list; one already here is shown and not offered.

const t = useT();

const { door, name, seed, read, dates, openKit } = defineProps<{
    door: BackupDoor;
    name: string;
    seed: string | undefined;
    read: (folder: string) => Promise<readonly DriveBackupFound[]>;
    /** Every backup the folder holds of one sandbox, where the computer's agent can list them. */
    dates: ((folder: string, slug: string) => Promise<readonly BackupGeneration[]>) | undefined;
    openKit: (content: string, passphrase: string) => Promise<RecoveryKitOpened>;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ start: [folder: string, sandboxes: readonly RunEntry[]] }>();

const folder = ref(seed ?? ``);
const folderId = useId();
// The folder the list below was read from: a field changed since reads nothing until looked at again.
const looked = ref<string | undefined>(undefined);
const found = shallowRef<readonly DriveBackupFound[] | undefined>(undefined);
const reading = ref(false);
const failure = shallowRef<NoticeModel | undefined>(undefined);
const chosen = ref(new Set<string>());
// Another date than the newest, by sandbox.
const snapshots = ref<Record<string, string | undefined>>({});

const restorable = (backup: DriveBackupFound): boolean => backup.keyHere && !backup.sandboxHere;
const titleOf = (backup: DriveBackupFound): string => backup.name ?? backup.slug;

const look = async (): Promise<void> => {
    const at = folder.value.trim();
    if (at === `` || reading.value) {
        return;
    }
    reading.value = true;
    failure.value = undefined;
    try {
        const backups = await read(at);
        found.value = backups;
        snapshots.value = {};
        looked.value = at;
        // Every one that can come back, chosen; a reader unticks rather than ticks eight.
        chosen.value = new Set(backups.filter(restorable).map((backup) => backup.slug));
    } catch (error) {
        found.value = undefined;
        failure.value = noticeFrom(error, t(`sandbox.deviceBackups.restore.readFailed`, { name }));
    } finally {
        reading.value = false;
    }
};

const pick = (slug: string, on: boolean): void => {
    const next = new Set(chosen.value);
    if (on) {
        next.add(slug);
    } else {
        next.delete(slug);
    }
    chosen.value = next;
};

// What can come back first, then what needs its key, then what is here already.
const rank = (backup: DriveBackupFound): number => (restorable(backup) ? 0 : backup.sandboxHere ? 2 : 1);
const listed = computed(() => [...(found.value ?? [])].sort((a, b) => rank(a) - rank(b)));

const keyless = computed(() => (found.value ?? []).filter((backup) => !backup.keyHere && !backup.sandboxHere));
const picks = computed(() => (found.value ?? []).filter((backup) => restorable(backup) && chosen.value.has(backup.slug)));

// ---- Opening a recovery kit, for the backups whose key is not here ----
const kitFile = shallowRef<File | undefined>(undefined);
const kitPassphrase = ref(``);
const kitInput = useTemplateRef<HTMLInputElement>(`kitInput`);
const kitPassId = useId();
const opening = ref(false);
const kitFailure = shallowRef<NoticeModel | undefined>(undefined);
const opened = shallowRef<RecoveryKitOpened | undefined>(undefined);
const kitReady = computed(() => kitFile.value !== undefined && [...kitPassphrase.value].length >= PASSPHRASE_MIN && !opening.value);

const chooseKit = (event: Event): void => {
    const input = event.target instanceof HTMLInputElement ? event.target : undefined;
    kitFile.value = input?.files?.[0];
};

const openTheKit = async (): Promise<void> => {
    const file = kitFile.value;
    if (file === undefined || !kitReady.value || opening.value) {
        return;
    }
    opening.value = true;
    kitFailure.value = undefined;
    try {
        opened.value = await openKit(await file.text(), kitPassphrase.value);
        kitPassphrase.value = ``;
        // The keys are here now: what the folder holds reads differently.
        folder.value = looked.value ?? folder.value;
        await look();
    } catch (error) {
        kitFailure.value = noticeFrom(error, t(`sandbox.deviceBackups.restore.kitFailed`));
    } finally {
        opening.value = false;
    }
};

const openedWords = computed(() => {
    const said = opened.value;
    if (said === undefined) {
        return undefined;
    }
    const written = said.imported.length + said.same.length;
    return said.conflicts.length === 0
        ? t(`sandbox.deviceBackups.restore.kitOpened`, { count: written }, written)
        : t(`sandbox.deviceBackups.restore.kitConflicts`, { count: written, names: said.conflicts.join(`, `) }, written);
});

// Opened afresh, it starts from the folder last used; a passphrase never waits in a field.
watch(open, (now) => {
    if (now) {
        folder.value = folder.value === `` ? (seed ?? ``) : folder.value;
        return;
    }
    kitPassphrase.value = ``;
    kitFailure.value = undefined;
});

const start = (): void => {
    const at = looked.value;
    if (at === undefined || picks.value.length === 0) {
        return;
    }
    open.value = false;
    emit(
        `start`,
        at,
        picks.value.map((backup) => ({ slug: backup.slug, name: titleOf(backup), snapshot: snapshots.value[backup.slug] })),
    );
};
</script>

<template>
    <Modal v-model:open="open" size="md" :header="t(`sandbox.deviceBackups.restore.title`)" :description="t(`sandbox.deviceBackups.restore.lead`, { name })">
        <div class="flex flex-col gap-4">
            <form class="flex flex-col gap-1.5" @submit.prevent="look">
                <label :for="folderId" class="text-xs text-muted">{{ t(`sandbox.deviceBackups.folderOn`, { name }) }}</label>
                <div class="flex flex-wrap items-center gap-2">
                    <input
                        :id="folderId"
                        v-model="folder"
                        spellcheck="false"
                        autocomplete="off"
                        :placeholder="folderExample(door)"
                        :class="ui.input(`min-w-0 flex-1 basis-60 font-mono`)"
                    />
                    <Button type="submit" tier="boring" :label="t(`sandbox.deviceBackups.restore.look`)" :loading="reading" :disabled="folder.trim() === ``">
                        <template #icon><Icon name="search" /></template>
                    </Button>
                </div>
            </form>

            <Notice v-if="failure" :of="failure" />

            <RowGroup v-if="found" :label="t(`sandbox.deviceBackups.restore.found`, { folder: looked ?? `` })">
                <RowNote v-if="found.length === 0" variant="empty">{{ t(`sandbox.deviceBackups.restore.none`) }}</RowNote>
                <Row v-for="backup in listed" :key="backup.slug" :as="restorable(backup) ? `label` : `div`" :title="titleOf(backup)">
                    <template #lead>
                        <Checkbox
                            :model-value="chosen.has(backup.slug) && restorable(backup)"
                            :binary="true"
                            size="small"
                            :disabled="!restorable(backup)"
                            :aria-label="titleOf(backup)"
                            @update:model-value="(on: boolean) => pick(backup.slug, on)"
                        />
                    </template>
                    <template #description>
                        {{
                            backup.bytes === null
                                ? t(`sandbox.deviceBackups.restore.taken`, { ago: timeAgo(backup.at, { days: true }) })
                                : t(`sandbox.deviceBackups.restore.takenSize`, { ago: timeAgo(backup.at, { days: true }), size: formatBinaryBytes(backup.bytes) })
                        }}<template v-if="backup.sandboxHere"> · {{ t(`sandbox.deviceBackups.restore.here`, { name }) }}</template>
                    </template>
                    <template v-if="dates && looked && restorable(backup)" #control>
                        <DriveDatePick v-model="snapshots[backup.slug]" :key="looked" :read="() => dates!(looked!, backup.slug)" />
                    </template>
                    <template v-if="!backup.sandboxHere && !backup.keyHere" #below>
                        <p :class="toneInk(`warning`, `text-xs`)">{{ t(`sandbox.deviceBackups.restore.noKey`, { name }) }}</p>
                    </template>
                </Row>
            </RowGroup>

            <!-- The keys the backups above need, from the kit saved before the reinstall. -->
            <form v-if="keyless.length > 0" class="flex flex-col gap-2" @submit.prevent="openTheKit">
                <LeaveAsk :when="kitPassphrase !== `` && !opening" @leave="kitPassphrase = ``" />
                <p class="text-sm font-medium text-content">{{ t(`sandbox.deviceBackups.restore.openKit`) }}</p>
                <div class="flex min-w-0 flex-wrap items-center gap-2">
                    <Button tier="boring" size="small" :label="t(`sandbox.deviceBackups.restore.chooseKit`)" @click="kitInput?.click()">
                        <template #icon><Icon name="upload" /></template>
                    </Button>
                    <span v-if="kitFile" class="min-w-0 truncate font-mono text-xs text-content">{{ kitFile.name }}</span>
                    <input ref="kitInput" type="file" accept=".ickit,application/json" class="hidden" @change="chooseKit" />
                </div>
                <div class="flex flex-col gap-1.5">
                    <label :for="kitPassId" class="text-xs text-muted">{{ t(`sandbox.deviceBackups.kit.passphrase`) }}</label>
                    <div class="flex flex-wrap items-center gap-2">
                        <input :id="kitPassId" v-model="kitPassphrase" type="password" autocomplete="off" maxlength="1024" :class="ui.input(`min-w-0 flex-1 basis-60`)" />
                        <Button type="submit" tier="boring" :label="t(`sandbox.deviceBackups.restore.openIt`)" :loading="opening" :disabled="!kitReady">
                            <template #icon><Icon name="key" /></template>
                        </Button>
                    </div>
                </div>
                <Notice v-if="kitFailure" :of="kitFailure" />
            </form>
            <p v-if="openedWords" class="flex items-start gap-1.5 text-xs text-content" role="status">
                <Icon name="check-circle" :class="toneInk(`success`, `shrink-0 text-2xs`)" aria-hidden="true" />{{ openedWords }}
            </p>
        </div>
        <template #footer>
            <Button :label="t(`ui.action.cancel`)" tier="quiet" @click="open = false" />
            <Button
                tier="accent"
                :label="t(`sandbox.deviceBackups.restore.start`, { count: picks.length }, picks.length)"
                :disabled="picks.length === 0"
                @click="start"
            >
                <template #icon><Icon name="undo" /></template>
            </Button>
        </template>
    </Modal>
</template>
