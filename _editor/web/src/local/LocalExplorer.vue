<!-- THE EXPLORER OF A FOLDER OF THIS COMPUTER: the workspace's own search box and tree, beside whatever is open, in a window on
     the folder (LocalFiles.vue) and in a tab of Intentic Browser's (tab/LocalTab.vue). What a window adds stands above and
     under it, in the slots. As wide as the workspace's, and tucked into the same bar. -->
<script setup lang="ts">
import { Icon, SideColumn, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, useTemplateRef } from "vue";
import WorkspaceTree from "../features/workspace/explorer/WorkspaceTree.vue";
import ExplorerSearchBar from "../features/workspace/search/ExplorerSearchBar.vue";
import type { ExplorerSearch } from "../features/workspace/search/useExplorerSearch";
import WorkspaceSearchResults from "../features/workspace/search/WorkspaceSearchResults.vue";
import { useWorkspaceTabs } from "../models/workspace/tabs/useWorkspaceTabs";
import { useWorkspaceTree } from "../models/workspace/tree/useWorkspaceTree";
import { defaultSidebarWidth, MAX_SIDEBAR_WIDTH, MIN_PANE_PX, MIN_SIDEBAR_WIDTH, useLayout } from "../workbench/window/useLayout";

const { name, search, loading, onAsk } = defineProps<{
    // The folder's, which its bar wears.
    name: string;
    // Kept by the page, which may put this away and bring it back.
    search: ExplorerSearch;
    // The folder's listing is not in yet.
    loading: boolean;
    // Starts an agent on one file, where there is a way to one: a surface that takes no `ask` has no row for it.
    onAsk?: ((path: string) => void) | undefined;
}>();
const selected = defineModel<string | undefined>("selected");
const tucked = defineModel<boolean>("tucked", { required: true });
const { sidebarWidth, setSidebarWidth } = useLayout();

const t = useT();
const { listingOf, hiddenIn, error, expanded, collapseAll } = useWorkspaceTree();
const tree = computed(() => listingOf(``) ?? []);
const rootHidden = computed(() => hiddenIn(``));
const { openFile, openAtLine, openDirectory } = useWorkspaceTabs();

// The outline the tree shows while the folder is read: rows of differing length, so it reads as a listing on its way.
const TREE_OUTLINE = [`w-24`, `w-32`, `w-20`, `w-40`, `w-28`, `w-36`, `w-16`] as const;

// The workspace explorer's own search (ExplorerSearchBar.vue): Name filters the tree, Text searches the folder's files
// and shows its matches in the tree's place. The same box, the same switches and the same answer as in a sandbox.
const { filter, scope, contentMode, results, clear: clearSearch } = search;
const {
    groups: searchGroups,
    total: searchTotal,
    files: searchFiles,
    partial: searchPartial,
    truncated: searchTruncated,
    searching,
    pending: searchPending,
    loadingMore: searchLoadingMore,
    loadMore: searchLoadMore,
    error: searchError,
    note: searchNote,
} = results;
const searchBar = useTemplateRef<InstanceType<typeof ExplorerSearchBar>>(`searchBar`);
// Into the search box, the folder's text asked for by name (Ctrl/Cmd+Shift+F) switching it to Text.
const focusSearch = async (asked?: `text`): Promise<void> => {
    if (asked !== undefined) {
        scope.value = asked;
    }
    await nextTick();
    searchBar.value?.focus();
};
const column = useTemplateRef<InstanceType<typeof SideColumn>>(`column`);
defineExpose({ focusSearch, focusBar: () => column.value?.focusBar() });
// Enter in the field opens the first match, at its line; filtering by name has none to open.
const openFirstMatch = (): void => {
    if (!contentMode.value) {
        return;
    }
    const [group] = searchGroups.value;
    const [hit] = group?.hits ?? [];
    if (group !== undefined && hit !== undefined) {
        openAtLine(group.path, hit.line, `keep`, hit);
    }
};
</script>

<template>
    <!-- Busy while the folder's listing is out: the outline below says so to the eye, this to a screen reader. -->
    <SideColumn
        ref="column"
        :width="sidebarWidth"
        @update:width="setSidebarWidth"
        v-model:tucked="tucked"
        column-class="min-h-0 pl-1"
        :title="name"
        :min="MIN_SIDEBAR_WIDTH"
        :max="MAX_SIDEBAR_WIDTH"
        :reset="defaultSidebarWidth()"
        :keep="MIN_PANE_PX"
        :aria-busy="loading"
    >
        <slot name="head" />
        <!-- The workspace's search box (Ctrl/Cmd+Shift+F for Text): matches take the tree's place, and Esc brings it back. -->
        <ExplorerSearchBar ref="searchBar" :search="search" @submit="openFirstMatch">
            <template #tools>
                <!-- Collapse every open folder; inert while a filter forces matches open or nothing is open. -->
                <button
                    v-if="!contentMode"
                    type="button"
                    :class="ui.iconButton({ size: `xs` }, `shrink-0 hover:bg-transparent`)"
                    :disabled="filter.trim() !== '' || expanded.size === 0"
                    v-tooltip.bottom="t(`workspace.workspaceDesktop.collapseAll`)"
                    :aria-label="t(`workspace.workspaceDesktop.collapseAllFolders`)"
                    @click="collapseAll"
                >
                    <Icon name="collapse-all" class="text-xs" />
                </button>
            </template>
        </ExplorerSearchBar>
        <p v-if="error" class="px-3 py-2 text-2xs text-danger">{{ error }}</p>
        <div v-if="contentMode" class="min-h-0 flex-1" @keydown.esc="clearSearch">
            <WorkspaceSearchResults
                :groups="searchGroups"
                :total="searchTotal"
                :files="searchFiles"
                :partial="searchPartial"
                :truncated="searchTruncated"
                :searching="searching"
                :pending="searchPending"
                :loading-more="searchLoadingMore"
                :error="searchError"
                :note="searchNote"
                :query="filter"
                @open-match="openAtLine"
                @load-more="searchLoadMore"
            />
        </div>
        <!-- The folder's rows, outlined until its listing is in: an unread folder is not an empty one. -->
        <div v-else-if="loading" class="min-h-0 flex-1 overflow-hidden px-2 py-1.5" aria-hidden="true">
            <div v-for="width in TREE_OUTLINE" :key="width" class="flex h-6 items-center gap-2 px-1">
                <span class="skeleton h-3 w-3 shrink-0 rounded-sm"></span>
                <span class="skeleton h-2.5" :class="width"></span>
            </div>
        </div>
        <div v-else class="min-h-0 flex-1 overflow-hidden">
            <WorkspaceTree
                :tree="tree"
                root-dir=""
                :root-hidden="rootHidden"
                :filter="filter"
                :selected-path="selected ?? null"
                @open-file="openFile"
                @open-directory="openDirectory"
                @pick="(entry) => (selected = entry.path)"
                @clear="selected = undefined"
                @ask="onAsk"
            />
        </div>
        <slot name="foot" />
    </SideColumn>
</template>
