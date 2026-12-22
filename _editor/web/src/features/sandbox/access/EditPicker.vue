<script setup lang="ts">
import { isSandboxPath } from "@intentic/sandbox-contract/policy/fence-paths";
import { Notice, type NoticeModel, SegmentedControl, type Tip } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { computed, ref } from "vue";
import FolderPicker from "../../../parts/sandbox/FolderPicker.vue";
import { areaName, useFolderAreas } from "./folders/useFolderAreas";
import MultiPick from "../../../components/pick/MultiPick.vue";
import type { PickSection } from "../../../components/pick/multiPick";
import { useT } from "@intentic/ui/i18n";

// WHERE ONE PERSON MAY CHANGE FILES BY HAND, inside what they may see: nowhere, everything they see, or the folders
// picked. Someone who sees the whole workspace picks any folders; someone who sees only some picks among those, so the
// picker cannot make an answer the daemon would refuse. Their agents' changes are a separate matter: those land when
// somebody who manages the sandbox lands them. Stored as areas, as what they see is (folders/useFolderAreas.ts).

const t = useT();

const {
    edit,
    see,
    disabled = false,
} = defineProps<{ edit: `none` | `all` | readonly string[]; see: readonly string[] | undefined; disabled?: boolean }>();
const emit = defineEmits<{ change: [edit: `none` | `all` | string[]] }>();

const { areas, foldersOf, areasFor } = useFolderAreas();
// The areas an edit may name inside what they see, each by its folders.
const seen = computed(() => (see === undefined ? [] : areas.value.filter((area) => see.includes(area.id))));

type Scope = `none` | `all` | `some`;
const scope = computed<Scope>(() => (edit === `none` || edit === `all` ? edit : `some`));
const held = computed<readonly string[]>(() => (edit === `none` || edit === `all` ? [] : edit));
// What each scope means rides on it as a hover card, rather than as a line under the control.
const tip = (title: string): Tip => ({ title, note: t(`sandbox.sandboxAccess.tipEditNote`) });
const SCOPES = computed(() => [
    { value: `none` as const, label: t(`sandbox.sandboxAccess.editNothing`), title: tip(t(`sandbox.sandboxAccess.tipEditNoneTitle`)) },
    ...(see === undefined
        ? [{ value: `all` as const, label: t(`sandbox.sandboxAccess.editEverything`), title: tip(t(`sandbox.sandboxAccess.tipEditAllTitle`)) }]
        : []),
    ...(see === undefined || seen.value.length > 0
        ? [{ value: `some` as const, label: t(`sandbox.sandboxAccess.onlySomeFolders`), title: tip(t(`sandbox.sandboxAccess.tipPickedFolders`)) }]
        : []),
]);
const pickScope = (next: Scope): void => emit(`change`, next === `some` ? [...held.value] : next);
const sections = computed<PickSection[]>(() => [
    { key: `areas`, entries: seen.value.map((area) => ({ value: area.id, label: areaName(area), detail: area.folders.join(`, `) })) },
]);

// Seeing everything, any folder may be picked, and is turned into the area admitting it.
const busy = ref(false);
const failure = ref<NoticeModel>();
const pickFolders = async (next: string[]): Promise<void> => {
    failure.value = undefined;
    busy.value = true;
    try {
        // allow(view-lifetime): the area made here admits one folder and is reused by the next pick of it, so a pick lost to a closing panel leaves nothing half done; the emit only fills the open panel's unsaved draft, which closes with it. The picker is held while it runs, so a press cannot repeat it.
        emit(`change`, await areasFor(next, held.value));
    } catch (error) {
        failure.value = noticeFrom(error, t(`sandbox.sandboxAccess.foldersFailed`));
    } finally {
        busy.value = false;
    }
};
</script>

<template>
    <div class="flex flex-col gap-2.5">
        <SegmentedControl :model-value="scope" :options="SCOPES" :class="{ 'pointer-events-none opacity-60': disabled }" @update:model-value="pickScope" />
        <template v-if="scope === `some`">
            <FolderPicker
                v-if="see === undefined"
                :model-value="foldersOf(held)"
                multiple
                :excludes="isSandboxPath"
                :disabled="disabled || busy"
                :label="t(`sandbox.sandboxAccess.editSection`)"
                :placeholder="t(`sandbox.sandboxAccess.noFolderPicked`)"
                @update:model-value="pickFolders"
            />
            <MultiPick
                v-else
                :sections="sections"
                :picked="held"
                :search-label="t(`sandbox.sandboxAccess.folderSearch`)"
                :aria-label="t(`sandbox.sandboxAccess.editSection`)"
                :disabled="disabled"
                @change="(next) => emit(`change`, next)"
            />
            <Notice v-if="failure" :of="failure" />
        </template>
    </div>
</template>
