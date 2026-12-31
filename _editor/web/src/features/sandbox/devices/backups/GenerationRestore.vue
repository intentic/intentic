<script setup lang="ts">
import type { BackupHolds } from "@intentic/sandbox-contract/schemas/device-backups";
import { Button, type ChoiceRow, ChoiceRows, ConfirmDialog, Icon, Modal, Notice, type NoticeModel, Row, RowGroup, RowNote, SkeletonRows, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, shallowRef, useId, watch } from "vue";
import { doubtWords, folderWords, generationSize, generationTitle } from "../../../../models/sandbox/devices/backups/backupGenerations";
import { type BackupDoor, folderExample } from "../../../../models/sandbox/devices/backups/deviceBackups";
import type { GenerationPick } from "./useGenerations";

// ONE BACKUP: WHAT IT HOLDS, AND PUTTING IT BACK (2026-12-31). The folders and conversations are read off the repository as it
// opens, so a date is chosen by what was there rather than by hope. Into a new folder beside everything else is offered
// first: most restores want one file back. Over the sandbox itself is asked again with what is lost by it.

const t = useT();

const { pick, door, name, now, own, held, read } = defineProps<{
    pick: GenerationPick;
    door: BackupDoor;
    /** The computer's name. */
    name: string;
    now: number;
    own: boolean;
    held: boolean;
    read: (pick: GenerationPick) => Promise<BackupHolds>;
}>();
const open = defineModel<boolean>("open", { required: true });
/** `start` with the folder its files go into, or with none for the sandbox itself. */
const emit = defineEmits<{ back: []; start: [to: string | undefined] }>();

const holds = shallowRef<BackupHolds | undefined>(undefined);
const failure = shallowRef<NoticeModel | undefined>(undefined);
watch(
    () => pick,
    async (asked) => {
        holds.value = undefined;
        failure.value = undefined;
        try {
            const answer = await read(asked);
            holds.value = asked === pick ? answer : holds.value;
        } catch (error) {
            failure.value = noticeFrom(error, t(`sandbox.deviceBackups.held.failed`));
        }
    },
    { immediate: true },
);

type Where = `folder` | `over`;
const where = ref<Where>(`folder`);
const whereId = useId();
const options = computed(
    () =>
        [
            { value: `folder`, title: t(`sandbox.deviceBackups.back.folderTitle`), note: t(`sandbox.deviceBackups.back.folderNote`, { name: pick.name }) },
            { value: `over`, title: t(`sandbox.deviceBackups.back.overTitle`, { name: pick.name }), note: t(`sandbox.deviceBackups.back.overNote`) },
        ] satisfies ChoiceRow<Where>[],
);
// That computer's home folder unless another is named: the new folder is made in it.
const folder = ref(door.device.facts?.home ?? ``);
const folderId = useId();
const ready = computed(() => !held && (where.value === `over` || folder.value.trim() !== ``));
const asking = ref(false);
const size = computed(() => generationSize(pick.generation));

const go = (): void => {
    if (!ready.value) {
        return;
    }
    if (where.value === `over`) {
        asking.value = true;
        return;
    }
    emit(`start`, folder.value.trim());
};
const confirm = (): void => {
    asking.value = false;
    emit(`start`, undefined);
};
</script>

<template>
    <Modal
        v-model:open="open"
        size="md"
        :header="t(`sandbox.deviceBackups.back.title`, { moment: generationTitle(pick.generation, now) })"
        :description="[pick.name, size].filter((each) => each !== undefined).join(` · `)"
    >
        <form class="flex flex-col gap-5" @submit.prevent="go">
            <Notice v-if="failure" :of="failure" />
            <RowGroup v-else :label="t(`sandbox.deviceBackups.held.heading`)">
                <RowNote v-if="pick.generation.doubt" icon="exclamation-triangle" tone="warning">{{ doubtWords(pick.generation.doubt) }}</RowNote>
                <SkeletonRows v-if="holds === undefined" :rows="2" :lead="false" description />
                <template v-else>
                    <Row :title="t(`sandbox.deviceBackups.held.folders`)" :description="folderWords(holds)" />
                    <Row
                        :title="t(`sandbox.deviceBackups.held.conversations`)"
                        :description="holds.conversations ? t(`sandbox.deviceBackups.held.in`) : t(`sandbox.deviceBackups.held.out`)"
                    />
                </template>
            </RowGroup>

            <div class="flex flex-col gap-2">
                <p :id="whereId" class="text-sm font-medium text-content">{{ t(`sandbox.deviceBackups.back.where`) }}</p>
                <ChoiceRows v-model="where" :options="options" :labelled-by="whereId" />
                <div v-if="where === `folder`" class="flex flex-col gap-1.5">
                    <label :for="folderId" class="text-xs text-muted">{{ t(`sandbox.deviceBackups.back.under`, { name }) }}</label>
                    <input
                        :id="folderId"
                        v-model="folder"
                        spellcheck="false"
                        autocomplete="off"
                        :placeholder="folderExample(door)"
                        :class="ui.input(`w-full font-mono`)"
                    />
                </div>
            </div>
        </form>
        <template #footer>
            <Button class="mr-auto" :label="t(`ui.action.back`)" tier="quiet" @click="emit(`back`)">
                <template #icon><Icon name="arrow-left" /></template>
            </Button>
            <Button :label="t(`ui.action.cancel`)" tier="quiet" @click="open = false" />
            <Button tier="accent" :label="where === `over` ? t(`sandbox.deviceBackups.back.restoreOver`) : t(`sandbox.deviceBackups.back.restore`)" :disabled="!ready" @click="go">
                <template #icon><Icon name="undo" /></template>
            </Button>
        </template>
    </Modal>
    <ConfirmDialog
        :open="asking"
        :header="t(`sandbox.deviceBackups.back.sure`, { name: pick.name, moment: pick.moment })"
        :description="own ? `${t(`sandbox.deviceBackups.back.lost`, { name: pick.name })} ${t(`sandbox.deviceBackups.back.ownPage`)}` : t(`sandbox.deviceBackups.back.lost`, { name: pick.name })"
        :confirm-label="t(`sandbox.deviceBackups.back.restore`)"
        confirm-icon="undo"
        @cancel="asking = false"
        @confirm="confirm"
    />
</template>
