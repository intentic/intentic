<script setup lang="ts">
import { Button, Checkbox, Modal, Notice, type NoticeModel, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, useId, watch } from "vue";
import { type BackupDoor, folderExample } from "../../../../models/sandbox/devices/backups/deviceBackups";

// WHERE THE COPY OUTSIDE A COMPUTER GOES (2026-12-31): one place for every sandbox on it, typed as that computer spells it,
// as the other folders of this section are. A folder on its own disk is refused by the computer, which alone knows its
// drives, unless something else carries it away: that is asked only then, under the refusal it answers. Setting it takes
// the first copy at once.

const t = useT();

const { door, name, place, busy, failure } = defineProps<{
    door: BackupDoor;
    /** The computer's name. */
    name: string;
    /** The place it has now, if any. */
    place: string | undefined;
    busy: boolean;
    failure: NoticeModel | undefined;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ set: [place: string, synced: boolean]; none: [] }>();

const typed = ref(place ?? ``);
const synced = ref(false);
// What the refusal below is of: a field changed since has not been refused yet.
const asked = ref<string | undefined>(undefined);
watch(open, (now) => {
    if (now) {
        typed.value = place ?? ``;
        synced.value = false;
        asked.value = undefined;
    }
});
const fieldId = useId();
const ready = computed(() => typed.value.trim() !== `` && !busy);
const refused = computed(() => (asked.value === typed.value.trim() && !busy ? failure : undefined));

const set = (): void => {
    if (ready.value) {
        asked.value = typed.value.trim();
        emit(`set`, asked.value, synced.value);
    }
};
</script>

<template>
    <Modal v-model:open="open" size="md" :header="t(`sandbox.deviceBackups.outside.title`, { name })" :description="t(`sandbox.deviceBackups.outside.lead`, { name })">
        <form class="flex flex-col gap-3" @submit.prevent="set">
            <div class="flex flex-col gap-1.5">
                <label :for="fieldId" class="text-xs text-muted">{{ t(`sandbox.deviceBackups.folderOn`, { name }) }}</label>
                <input :id="fieldId" v-model="typed" spellcheck="false" autocomplete="off" :placeholder="folderExample(door)" :class="ui.input(`w-full font-mono`)" />
            </div>
            <Notice v-if="refused" :of="refused" />
            <label v-if="refused || synced" class="flex items-center gap-2 text-xs text-content">
                <Checkbox v-model="synced" :binary="true" size="small" />{{ t(`sandbox.deviceBackups.outside.synced`) }}
            </label>
        </form>
        <template #footer>
            <Button v-if="place" class="mr-auto" tier="quiet" :label="t(`sandbox.deviceBackups.outside.stop`)" :disabled="busy" @click="emit(`none`)" />
            <Button :label="t(`ui.action.cancel`)" tier="quiet" @click="open = false" />
            <Button tier="accent" :label="t(`sandbox.deviceBackups.outside.set`)" :loading="busy" :disabled="!ready" @click="set" />
        </template>
    </Modal>
</template>
