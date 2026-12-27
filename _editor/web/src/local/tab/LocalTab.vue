<!-- A FILE, A FOLDER OR AN ARCHIVE OF THIS COMPUTER IN A TAB OF INTENTIC BROWSER'S (the app's browser/documents.rs): a file as
     its viewer draws it and nothing round it, a folder's or an archive's files beside whichever is open (TabFiles.vue).
     Read-only, and with no way to an agent: that is a window's on the same folder (LocalFiles.vue). A drop is not this
     page's to take, so what is dropped on it opens beside it, as on any page. -->
<script setup lang="ts">
import { EmptyState } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onScopeDispose, ref } from "vue";
import { localFace } from "../../app/environments/local";
import { useExtensionHost } from "../../extension-host/useExtensionHost";
import FileViewer from "../../features/workspace/viewers/FileViewer.vue";
import { useWorkspaceTabs } from "../../models/workspace/tabs/useWorkspaceTabs";
import { useWorkspaceTree } from "../../models/workspace/tree/useWorkspaceTree";
import { ASKS, ownSearch } from "./ownSearch";
import TabFiles from "./TabFiles.vue";

const t = useT();
const face = localFace();
const file = face?.file;
useExtensionHost();

const { entry } = useWorkspaceTree();
const { tabs, openFile, closeTabIds, jumpIn } = useWorkspaceTabs();
if (file !== undefined) {
    closeTabIds(new Set(tabs.value.map(({ id }) => id)));
    openFile(file, `keep`);
}
// The one file there is to show; none once a link in it has opened another, which stand side by side as in a folder.
const alone = computed(() => {
    const [first, second] = tabs.value;
    return file === undefined || second !== undefined ? undefined : first?.kind === `file` ? first.path : file;
});
const gone = ref(false);

const asked = (event: Event): void => {
    if (ownSearch()) {
        event.preventDefault();
    }
};
document.addEventListener(ASKS, asked);
onScopeDispose(() => document.removeEventListener(ASKS, asked));
</script>

<template>
    <main id="main-content" class="flex h-screen overflow-hidden bg-canvas text-content">
        <TabFiles v-if="alone === undefined" />
        <EmptyState v-else-if="gone" class="flex-1" :title="t(`local.browser.trouble.gone`, { name: face?.name ?? `` })" />
        <FileViewer v-else class="min-w-0 flex-1" :path="alone" :meta="entry(alone)" :line="jumpIn(alone)" @gone="gone = true" />
    </main>
</template>
