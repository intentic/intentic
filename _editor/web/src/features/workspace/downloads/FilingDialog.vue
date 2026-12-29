<!-- What filing goes by: whether it runs, what each folder is for, and what the person's own moves taught it. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { Button, Icon, Modal, Row, RowGroup, ToggleSwitch, ui } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { DOWNLOADS, ruleFiles, useFiling } from "../../../models/downloads/useFiling";
import FilingFolderRow from "./FilingFolderRow.vue";

const open = defineModel<boolean>("open", { required: true });

const t = useT();
const { filing, getting, modelFailure, turn, setFolder, forget, writeLines } = useFiling(open);
const failed = ref<string>();
const act = async (work: () => Promise<unknown>): Promise<void> => {
    failed.value = undefined;
    try {
        await work();
    } catch (error) {
        failed.value = errorMessage(error);
    }
};
const isWriting = ref(false);
const write = async (): Promise<void> => {
    isWriting.value = true;
    await act(writeLines);
    isWriting.value = false;
};

const status = computed(() => {
    if (filing.value === undefined || filing.value.model.state === `ready`) {
        return undefined;
    }
    const { label, bytes } = filing.value.model;
    return getting.value === undefined
        ? t(`downloads.filing.modelToGet`, { label, size: formatBytes(bytes) })
        : [t(`downloads.filing.getting`, { label }), getting.value].filter((part) => part !== ``).join(` · `);
});
const isMissingLines = computed(() => filing.value?.folders.some(({ line }) => line === undefined) === true);
</script>

<template>
    <Modal v-model:open="open" :header="t(`downloads.filing.title`)">
        <div v-if="filing" class="flex flex-col gap-5">
            <RowGroup>
                <Row as="label" :title="t(`downloads.filing.switch`)" :description="status">
                    <template #control>
                        <ToggleSwitch :model-value="filing.on" :aria-label="t(`downloads.filing.switch`)" @update:model-value="act(() => turn($event))" />
                    </template>
                </Row>
            </RowGroup>
            <RowGroup :label="t(`downloads.filing.folders`)">
                <template v-if="filing.writes && isMissingLines" #actions>
                    <Button tier="boring" size="small" :label="t(`downloads.filing.writeLines`)" :loading="isWriting" @click="write">
                        <template #icon><Icon name="sparkles" /></template>
                    </Button>
                </template>
                <p v-if="filing.folders.length === 0" class="py-2 text-xs text-muted">{{ t(`downloads.filing.noFolders`) }}</p>
                <FilingFolderRow v-for="folder in filing.folders" :key="folder.path" :folder="folder" @change="act(() => setFolder($event))" />
            </RowGroup>
            <RowGroup v-if="filing.rules.length > 0" :label="t(`downloads.filing.learned`)">
                <Row v-for="rule in filing.rules" :key="rule.id" :title="ruleFiles(rule)" :description="rule.folder === DOWNLOADS ? t(`downloads.filing.stays`) : rule.folder">
                    <template #control>
                        <button
                            type="button"
                            :class="ui.iconButton({ size: `sm`, round: true })"
                            :aria-label="`${t(`downloads.filing.forget`)}: ${ruleFiles(rule)}`"
                            v-tooltip.bottom="t(`downloads.filing.forget`)"
                            @click="act(() => forget(rule))"
                        >
                            <Icon name="times" class="text-2xs" />
                        </button>
                    </template>
                </Row>
            </RowGroup>
            <p v-if="failed ?? modelFailure" class="text-xs text-danger" role="alert">{{ failed ?? modelFailure }}</p>
        </div>
    </Modal>
</template>
