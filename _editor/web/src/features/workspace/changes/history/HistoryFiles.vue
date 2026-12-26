<!-- The files of one point in history, by module: a few stand open, more wait behind their module's line. -->
<script setup lang="ts" generic="T extends ListedFile">
import { ChangeStatusMark, DiffStat, Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { basename, parentDir } from "@intentic/ui/path";
import { computed, reactive, ref } from "vue";
import ChangeRowName from "../../../../components/ChangeRowName.vue";
import ModuleLabel from "../../../../components/ModuleLabel.vue";
import { type FileGroup, fileGroups, inWorkspace, type ListedFile, twinNames } from "../../../../models/changes/merged/mergedFiles";
import type { OpenMode } from "../../../../models/workspace/tabs/workspaceTabs";
import { useModules } from "../../health/useModules";

const t = useT();
const { modulesOf } = useModules();

const { files, current } = defineProps<{
    files: readonly T[];
    /** The file on screen beside the list, by its key. */
    current?: string | undefined;
}>();
const emit = defineEmits<{ open: [file: T, mode: OpenMode] }>();

// Files that need no folding away: past this many the modules alone say where the work went.
const FEW_FILES = 8;
// Modules a wide change names before "more": the biggest come first, and a sweep of the repository reaches a hundred.
const MODULES_SHOWN = 6;
// Files a module shows before "more", most changed first: a sweep of the tests puts a thousand in one.
const FILES_SHOWN = 25;

const groups = computed(() => fileGroups(files, modulesOf, t(`shared.workspace`)));
const twins = computed(() => new Map(groups.value.map((group) => [group.key, twinNames(group.files)])));
const folderOf = (group: FileGroup<T>, { path }: T): string | undefined =>
    twins.value.get(group.key)?.has(basename(path)) === true ? basename(parentDir(path)) : undefined;
const all = ref(false);
// One module more than fits is no longer than the line that would stand for it.
const cut = computed(() => !all.value && groups.value.length > MODULES_SHOWN + 1);
const shown = computed(() => (cut.value ? groups.value.slice(0, MODULES_SHOWN) : groups.value));

const openAtFirst = computed(() => files.length <= FEW_FILES || groups.value.length === 1);
const turned = reactive(new Set<string>());
const isOpen = (group: FileGroup<T>): boolean => openAtFirst.value !== turned.has(group.key);
const toggle = (group: FileGroup<T>): void => {
    if (!turned.delete(group.key)) {
        turned.add(group.key);
    }
};
const whole = reactive(new Set<string>());
const listed = (group: FileGroup<T>): readonly T[] => (whole.has(group.key) ? group.files : group.files.slice(0, FILES_SHOWN));
</script>

<template>
    <div>
        <ul>
            <li v-for="group in shown" :key="group.key">
                <button
                    type="button"
                    data-line
                    class="ui-row-select flex w-full items-center gap-1.5 rounded py-1 pr-2 pl-1.5 text-left max-md:min-h-11"
                    :aria-expanded="isOpen(group)"
                    @click="toggle(group)"
                >
                    <Icon :name="isOpen(group) ? `chevron-down` : `chevron-right`" class="w-2.5 shrink-0 text-3xs text-subtle" />
                    <ModuleLabel :name="group.name" :packaged="group.packaged" />
                    <span class="flex-1 text-3xs text-subtle tabular-nums">{{ group.files.length }}</span>
                    <DiffStat :additions="group.additions" :deletions="group.deletions" />
                </button>
                <ul v-if="isOpen(group)" class="pb-1">
                    <li v-for="file in listed(group)" :key="file.key" class="hf-file">
                        <button
                            type="button"
                            data-line="file"
                            class="ui-row-select flex w-full items-center gap-1.5 rounded py-0.5 pr-2 pl-5.5 text-left max-md:min-h-11"
                            :class="{ 'ui-row-select-on': file.key === current }"
                            :aria-current="file.key === current || undefined"
                            @click="emit(`open`, file, `preview`)"
                            @dblclick="emit(`open`, file, `keep`)"
                        >
                            <ChangeStatusMark :status="file.status" />
                            <ChangeRowName :path="file.path" :label="inWorkspace(file.repo, file.path)" :folder="folderOf(group, file)" named />
                            <DiffStat :additions="file.additions" :deletions="file.deletions" />
                        </button>
                    </li>
                    <li v-if="listed(group).length < group.files.length">
                        <button type="button" data-line class="touch-target ui-row-select w-full rounded py-1 pl-10 text-left text-2xs text-subtle" @click="whole.add(group.key)">
                            {{ t(`workspace.historyPanel.moreFiles`, { count: group.files.length - FILES_SHOWN }, group.files.length - FILES_SHOWN) }}
                        </button>
                    </li>
                </ul>
            </li>
        </ul>
        <button v-if="cut" type="button" data-line class="touch-target ui-row-select w-full rounded py-1 pl-9.5 text-left text-2xs text-subtle" @click="all = true">
            {{ t(`workspace.historyPanel.moreModules`, { count: groups.length - shown.length }, groups.length - shown.length) }}
        </button>
    </div>
</template>

<style scoped>
/* Cheap windowing without a virtual scroller: content-visibility skips paint for off-screen rows. */
.hf-file {
    content-visibility: auto;
    contain-intrinsic-size: auto 22px;
}
/* A phone's row is a thumb tall (its button's max-md:min-h-11): held shorter, each grew as it was first drawn and moved the rest. */
@media (width < 48rem) {
    .hf-file {
        contain-intrinsic-size: auto 2.75rem;
    }
}
</style>
