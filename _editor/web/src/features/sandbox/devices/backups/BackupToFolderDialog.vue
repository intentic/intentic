<script setup lang="ts">
import { Button, Icon, Modal, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useId, watch } from "vue";
import type { BackupDoor } from "../../../../models/sandbox/devices/backups/deviceBackups";
import { folderExample } from "../../../../models/sandbox/devices/backups/deviceBackups";

// "BACK UP TO A FOLDER…" (2026-12-15): every sandbox on the computer into one folder there, a USB drive or a network
// share, typed as that computer spells it: the editor cannot list another computer's drives, and the path is the
// answer anyway. Seeded with the folder last used on it from this browser. The run itself is the section's.

const t = useT();

const { door, name, count, seed } = defineProps<{
    door: BackupDoor;
    /** The computer's name. */
    name: string;
    /** How many sandboxes it backs up. */
    count: number;
    /** The folder last used here, if any. */
    seed: string | undefined;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ start: [folder: string] }>();

const folder = ref(seed ?? ``);
watch(open, (now) => {
    if (now) {
        folder.value = seed ?? folder.value;
    }
});
const fieldId = useId();
const ready = computed(() => folder.value.trim() !== `` && count > 0);

const start = (): void => {
    if (!ready.value || !open.value) {
        return;
    }
    open.value = false;
    emit(`start`, folder.value.trim());
};
</script>

<template>
    <Modal v-model:open="open" size="sm" :header="t(`sandbox.deviceBackups.toFolder.title`)" :description="t(`sandbox.deviceBackups.toFolder.lead`, { name, count }, count)">
        <form class="flex flex-col gap-1.5" @submit.prevent="start">
            <label :for="fieldId" class="text-xs text-muted">{{ t(`sandbox.deviceBackups.folderOn`, { name }) }}</label>
            <input
                :id="fieldId"
                v-model="folder"
                spellcheck="false"
                autocomplete="off"
                :placeholder="folderExample(door)"
                :class="ui.input(`w-full font-mono`)"
            />
            <p class="text-xs text-muted">{{ t(`sandbox.deviceBackups.toFolder.kitNeeded`) }}</p>
        </form>
        <template #footer>
            <Button :label="t(`ui.action.cancel`)" tier="quiet" @click="open = false" />
            <Button tier="accent" :label="t(`sandbox.deviceBackups.toFolder.start`)" :disabled="!ready" @click="start">
                <template #icon><Icon name="download" /></template>
            </Button>
        </template>
    </Modal>
</template>
