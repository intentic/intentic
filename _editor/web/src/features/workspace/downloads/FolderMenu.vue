<!-- Where a file goes, picked from the folders the sandbox files into, or from every folder there is. -->
<script setup lang="ts">
import type { FilingFolder } from "@intentic/sandbox-contract/schemas/filing";
import { Button, Icon, type PickerOption, PickerPanel, ResponsiveOverlay, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref, watch } from "vue";
import { DOWNLOADS } from "../../../models/downloads/useFiling";
import FolderTree from "../../../parts/sandbox/FolderTree.vue";

const { anchor, folders, now, suggested } = defineProps<{
    anchor: HTMLElement | undefined;
    folders: readonly FilingFolder[];
    /** Where the file is. */
    now: string;
    /** The folder it seems to belong in, which stands first. */
    suggested?: string | undefined;
}>();
const open = defineModel<boolean>("open", { required: true });
const emit = defineEmits<{ pick: [folder: string] }>();

const t = useT();
const { mobile } = useDevice();
const all = ref(false);
watch(open, () => (all.value = false));

const optionOf = ({ path, line }: Pick<FilingFolder, `path` | `line`>): PickerOption => ({
    value: path,
    label: path === DOWNLOADS ? t(`browsers.tools.downloads`) : path,
    icon: path === DOWNLOADS ? `download` : `folder`,
    ...(line === undefined ? {} : { hint: line }),
});
const options = computed((): PickerOption[] => {
    const known = [{ path: DOWNLOADS }, ...folders];
    const first = known.filter(({ path }) => path === suggested);
    return [...first, ...known.filter((folder) => !first.includes(folder))].map(optionOf);
});

const pick = (folder: string): void => {
    open.value = false;
    if (folder !== now) {
        emit(`pick`, folder);
    }
};
</script>

<template>
    <ResponsiveOverlay v-model="open" :anchor="anchor" side="bottom" cross="start" :header="t(`downloads.filing.moveTo`)" panel-class="w-80 max-w-[90vw] p-1">
        <FolderTree v-if="all" :picked="[now]" @pick="pick" />
        <template v-else>
            <PickerPanel
                :options="options"
                :selected-value="now"
                :list-label="t(`downloads.filing.moveTo`)"
                :autofocus="!mobile"
                @pick="pick($event.value)"
                @close="open = false"
            />
            <Button tier="quiet" size="small" :label="t(`downloads.filing.otherFolder`)" @click="all = true">
                <template #icon><Icon name="folder-open" /></template>
            </Button>
        </template>
    </ResponsiveOverlay>
</template>
