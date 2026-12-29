<!-- What filing goes by: whether it runs, what each folder is for, and what the person's own moves taught it. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { Button, Icon, Modal, Row, RowGroup, ToggleSwitch, ui } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { here, page } from "../../../lib/routes/links";
import { DOWNLOADS, filingModels, ruleFiles, useFiling } from "../../../models/downloads/useFiling";
import FilingFolderRow from "./FilingFolderRow.vue";

const open = defineModel<boolean>("open", { required: true });

const t = useT();
const { filing, getting, modelFailure, turn, setFolder, forget, writeLines } = useFiling(open);
const jobs = here(page.sandboxSettings(`agent`, { query: { section: `jobs`, job: `file-downloads` } }));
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

// What it runs on, or what turning it on downloads where nothing connected can do it.
const model = computed(() => {
    if (filing.value === undefined) {
        return undefined;
    }
    const { label, bytes, state } = filing.value.model;
    if (getting.value !== undefined) {
        return [t(`downloads.filing.getting`, { label }), getting.value].filter((part) => part !== ``).join(` · `);
    }
    if (filing.value.runsOn.length > 0) {
        return filingModels(filing.value.runsOn);
    }
    return state === `missing` ? t(`downloads.filing.modelToGet`, { label, size: formatBytes(bytes) }) : t(`sandbox.agentModels.noModelsYet`);
});
const isMissingLines = computed(() => filing.value?.folders.some(({ line }) => line === undefined) === true);
</script>

<template>
    <Modal v-model:open="open" :header="t(`downloads.filing.title`)">
        <div v-if="filing" class="flex flex-col gap-5">
            <RowGroup>
                <Row as="label" :title="t(`downloads.filing.switch`)">
                    <template #control>
                        <ToggleSwitch :model-value="filing.on" :aria-label="t(`downloads.filing.switch`)" @update:model-value="act(() => turn($event))" />
                    </template>
                </Row>
                <Row :title="t(`shared.model`)" :description="model">
                    <template #control>
                        <Button :as="RouterLink" :to="jobs" tier="quiet" size="small" :label="t(`downloads.filing.change`)" @click="open = false" />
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
