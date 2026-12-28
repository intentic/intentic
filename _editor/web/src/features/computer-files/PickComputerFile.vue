<!-- FILES CHOSEN FROM A CONNECTED COMPUTER (2026-12-28), for whatever takes files: which computer where there are several, then
     its files, each press ticking one, then the one press that hands them over. -->
<script setup lang="ts">
import { Button, EmptyState, Modal, Picker } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import type { PickedComputerFile } from "../../models/computer-files/computerFiles";
import { useFileComputers } from "../../models/computer-files/fileComputers";
import type { FilesPlace } from "../../models/sandbox/devices/deviceLinks";
import ComputerFiles from "./ComputerFiles.vue";

const t = useT();

const { confirm } = defineProps<{
    /** What the last press does with them: "Attach". "Choose" when the asker has no word of its own. */
    confirm?: string;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ pick: [files: PickedComputerFile[]] }>();

const computers = useFileComputers(open);
const chosen = ref<string>();
const computer = computed(() => computers.value.find((each) => each.key === chosen.value) ?? computers.value[0]);
const options = computed(() => computers.value.map((each) => ({ value: each.key, label: each.label, icon: `desktop` as const })));
const at = ref<FilesPlace>({});
const picked = ref<readonly PickedComputerFile[]>([]);
const choose = (key: string | undefined): void => {
    chosen.value = key;
    at.value = {};
};
// Opened afresh each time on the computer it was left at, with nothing ticked.
watch(open, (now) => {
    if (now) {
        picked.value = [];
        at.value = { ...at.value, file: undefined };
    }
});
const done = (): void => {
    emit(`pick`, [...picked.value]);
    open.value = false;
};
</script>

<template>
    <Modal v-model:open="open" size="lg" :header="t(`sandbox.computerFiles.pickTitle`)">
        <EmptyState v-if="computer === undefined" icon="desktop" :title="t(`sandbox.computerFiles.noComputer`)" class="py-14" />
        <ComputerFiles
            v-else
            :key="computer.key"
            v-model:at="at"
            v-model:picked="picked"
            :computer="computer"
            picking
            class="min-h-[min(60dvh,34rem)]"
        >
            <template v-if="computers.length > 1" #lead>
                <Picker
                    :model-value="computer.key"
                    :options="options"
                    :aria-label="t(`sandbox.computerFiles.computer`)"
                    @update:model-value="choose"
                />
            </template>
        </ComputerFiles>
        <template #footer>
            <Button tier="quiet" :label="t(`ui.action.cancel`)" @click="open = false" />
            <Button tier="accent" :label="confirm ?? t(`sandbox.computerFiles.choose`)" :disabled="picked.length === 0" @click="done">
                <template v-if="picked.length > 1" #default>{{ confirm ?? t(`sandbox.computerFiles.choose`) }} · {{ picked.length }}</template>
            </Button>
        </template>
    </Modal>
</template>
