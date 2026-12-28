<!-- The files of a tab that shows more than one: a folder's or an archive's in its explorer beside the ones opened, or a
     file's own beside those its links opened. -->
<script setup lang="ts">
import { EmptyState, Icon, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { provide, ref } from "vue";
import { localFace } from "../../app/environments/local";
import EditorPane from "../../features/workspace/files/EditorPane.vue";
import { HOISTED_CONTEXT } from "../../features/workspace/files/viewerChrome";
import { useExplorerSearch } from "../../features/workspace/search/useExplorerSearch";
import { useWorkspaceTabs } from "../../models/workspace/tabs/useWorkspaceTabs";
import FolderOpening from "../FolderOpening.vue";
import LocalExplorer from "../LocalExplorer.vue";
import { useFolderListing } from "../useFolderListing";

const t = useT();
const face = localFace();
const isFolder = face?.file === undefined;

const { loading, empty } = useFolderListing();
const { selectTab, keepTab, closeTabIds } = useWorkspaceTabs();
const explorerSearch = useExplorerSearch();
const selected = ref<string>();
const explorerTucked = ref(false);
const explorer = ref<InstanceType<typeof LocalExplorer>>();
const tuckAway = (): void => {
    explorerTucked.value = true;
    explorer.value?.focusBar();
};
// The open file's controls ride the row its tab is in.
provide(HOISTED_CONTEXT, true);
</script>

<template>
    <LocalExplorer
        v-if="isFolder"
        ref="explorer"
        v-model:selected="selected"
        v-model:tucked="explorerTucked"
        :name="face?.name ?? ``"
        :search="explorerSearch"
        :loading="loading"
    />
    <EditorPane pane="main" :empty="empty || loading" @select="selectTab" @keep="keepTab" @close="(id) => closeTabIds(new Set([id]))">
        <template #empty>
            <FolderOpening v-if="loading" :name="face?.name ?? ``" />
            <EmptyState v-else class="flex-1" icon="folder" :title="t(`workspace.workspaceTree.emptyFolder`)" />
        </template>
        <!-- Tucked away, the explorer has its bar here instead. -->
        <template v-if="isFolder && !explorerTucked" #lead>
            <button
                type="button"
                :class="ui.iconButton({ size: `md` }, `mx-1 self-center`)"
                v-tooltip.bottom="t(`local.localFiles.toggleFolder`)"
                :aria-label="t(`local.localFiles.toggleFolder`)"
                aria-expanded="true"
                @click="tuckAway"
            >
                <Icon name="bars" class="text-sm" />
            </button>
        </template>
    </EditorPane>
</template>
