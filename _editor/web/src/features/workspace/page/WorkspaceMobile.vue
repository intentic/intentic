<script setup lang="ts">
import { useLoaded } from "@intentic/extension-api";
import {
    Await,
    BottomSheet,
    Button,
    clipboardOf,
    FloatingAction,
    formatCount,
    iconForEntry,
    Modal,
    type NoticeModel,
    NoticeStack,
    PullToRefresh,
    SearchBar,
    SegmentedControl,
    StatusBadge,
    toneHover,
    ui,
    usePageBack,
} from "@intentic/ui";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { type SidebarPanel, useLayout } from "../../../workbench/window/useLayout";
import { reportOpenPath } from "../../../workbench/presence/usePresence";
import { outgoingMark, outgoingSummary } from "../../../models/workspace/push/outgoingWork";
import { useDiffStat } from "../changes/useDiffStat";
import { useChanges } from "../../../models/changes/useChanges";
import { warmMonaco } from "../files/useMonaco";
import { useUploadQueue } from "../files/upload/useUploadQueue";
import { useExplorerSearch } from "../search/useExplorerSearch";
import { matchToggles } from "../../../models/workspace/search/useSearchOptions";
import { useWorkspaceRoute } from "../health/useWorkspaceRoute";
import { here, page } from "../../../lib/routes/links";
import { useWorkspaceTabs } from "../../../models/workspace/tabs/useWorkspaceTabs";
import { useWorkspaceTree } from "../../../models/workspace/tree/useWorkspaceTree";
import { useNotifications } from "../../../workbench/notifications/notifications";
import DiffToolbar from "../viewers/DiffToolbar.vue";
import DiffSkeleton from "../viewers/DiffSkeleton.vue";
import FileDiffPane from "../viewers/FileDiffPane.vue";
import type { DiffPayload } from "@intentic/extension-api";
import type { OpenMode } from "../../../models/workspace/tabs/workspaceTabs";
import { specialChip } from "../explorer/specialPaths";
import { useAudience } from "../../../app/useAudience";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { holdsLockedWorkspacePath } from "@intentic/sandbox-contract/state/locked-folders";
import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { filesToEntries } from "../../../models/workspace/tree/dropEntries";
import { opensAsFolder } from "../../../models/workspace/files/archiveEntries";
import { downloadEntries } from "../files/downloadEntries";
import { withProvisionalEntries } from "../../../models/workspace/files/provisionalEntries";
import { explorerShows, technicalHidden } from "../explorer/explorerFilter";
import { deadLink } from "../explorer/tree/treeRows";
import { createFileVerbs } from "../explorer/tree/fileVerbs";
import { fileVerbSeams } from "../explorer/tree/fileVerbSeams";
import { useEmptyDirs } from "../explorer/useEmptyDirs";
import FileViewer from "../viewers/FileViewer.vue";
import HistoryPanel from "../changes/history/HistoryPanel.vue";
import ReviewPanel from "../changes/ReviewPanel.vue";
import SavePanel from "../changes/save/SavePanel.vue";
import BringProjectButton from "../explorer/BringProjectButton.vue";
import WorkspaceDirChip from "../explorer/WorkspaceDirChip.vue";
import WorkspaceScopeChip from "../explorer/WorkspaceScopeChip.vue";
import { isShared, scopeFields, scopeKey, workspaceDir, workspaceView } from "../../../app/workspaceScope";
import { withinScope } from "../../../app/projectScope";
import WorkspaceSearchResults from "../search/WorkspaceSearchResults.vue";
import { basename, parentDir } from "@intentic/ui/path";
import { useT } from "@intentic/ui/i18n";
import { accessWords } from "../../../client/sandbox/access/accessWords";

// Drill-down file browser (one directory per screen) plus Changes/Restore Points panels and a full-screen
// read-only viewer. Navigation state lives in the route (`?dir=`, `?file=`, `?diff=`), so OS back is up/close
// and deep links work. Desktop affordances (drag-drop, tab strip, edit) become a picker FAB, a long-press sheet, and
// read-only files.

const t = useT();

const route = useRoute();
const router = useRouter();
const layout = useLayout();
// Published by the shell off the Menu (Files is not a tab); undefined on Review's own Changes panel.
const back = usePageBack();
const words = useVocabulary();
const { maker } = useAudience();
const changes = useChanges(workspaceView);
const store = useWorkspaceTree();
const { entriesByPath, entry, listingOf, hiddenIn, keepListed, error, isLoading, refetch, run, actionError, canWriteAt, lazyLoading } = store;
// The tree query reports a raw message; this view knows the user was trying to see their files.
const treeNotice = computed<NoticeModel | undefined>(() =>
    error.value === undefined ? undefined : { tone: `danger`, title: t(`workspace.workspaceMobile.couldntLoadFiles`), detail: error.value },
);
const { enqueue } = useUploadQueue();
const { say } = useNotifications();
// Open file lives in the URL, synced by useWorkspaceRoute; this view keeps only its own state (dir, diff).
const { tabs, activeId, activeTab, openLine, openFile, openAtLine, openDiff } = useWorkspaceTabs();
useWorkspaceRoute();

// Route-driven navigation. The browser's floor is the open project when there is one (workspaceDir), the way the
// desktop tree roots at it: a `?dir=` outside it names nothing this screen may show, so it reads as the root instead.
const dir = computed(() => {
    const asked = route.query[`dir`];
    return typeof asked === `string` && withinScope(asked) ? asked : workspaceDir.value;
});
const openPath = computed(() => (activeTab.value?.kind === `file` ? activeTab.value.path : undefined));
const diffId = computed(() => (typeof route.query[`diff`] === `string` ? route.query[`diff`] : undefined));

const openDir = (path: string): void => {
    // Browsing a folder leaves any open file; clear the path segment along with the query. The root carries no `?dir=`,
    // whatever it is called, so the address of "where this screen starts" doesn't change when the project does.
    void router.push({ path: here(page.workspace()), query: { ...scopeFields(workspaceView.value), dir: path === workspaceDir.value ? undefined : path } });
};
// A folder path means nothing under a different project root, so opening or clearing a project starts at its floor.
watch(workspaceDir, () => {
    if (typeof route.query[`dir`] === `string`) {
        void router.replace({ path: here(page.workspace()), query: scopeFields(workspaceView.value) });
    }
});
const openDiffNav = (payload: DiffPayload, mode: OpenMode): void => {
    openDiff(payload, mode);
    void router.push({ path: here(page.workspace()), query: { ...route.query, diff: activeId.value ?? undefined } });
};

// A reload can leave `?diff=` with no matching tab, since a diff lives only in the tabs singleton; that case
// drops the param.
const diffTab = computed(() => {
    const tab = tabs.value.find((candidate) => candidate.id === diffId.value);
    return tab?.kind === `diff` ? tab : undefined;
});
// What the open diff shows once its comments are out, for the bar above it (see useDiffStat).
const { stat: diffStat, onStat: setDiffStat } = useDiffStat(diffId);
watch(
    [diffId, diffTab],
    ([id, tab]) => {
        if (id !== undefined && tab === undefined) {
            void router.replace({ query: { ...route.query, diff: undefined } });
        }
    },
    { immediate: true },
);

// The gap between clicking a changed file and its content arriving: whether the file is binary is part of the answer,
// so the viewer mounts once, with content.
const diff = useLoaded(() => ({
    data: diffTab.value?.pending === true ? undefined : diffTab.value,
    error: undefined,
    fetching: diffTab.value?.pending === true,
    wanted: diffTab.value !== undefined,
}));

// Presence: announces which file this tab has open.
watch(openPath, (path) => reportOpenPath(path), { immediate: true });
onBeforeUnmount(() => reportOpenPath(undefined));
// Loads Monaco (+ Shiki bridge) at the first touch in the files rather than up front (useMonaco.ts warmMonaco).
onMounted(() => rootEl.value?.addEventListener(`pointerover`, warmMonaco, { once: true }));

const openMeta = computed(() => entry(openPath.value));

// The current directory's listing.
// Which panel shows is part of the address (`?panel=`), like `?dir=`/`?diff=` above it, so back and deep links
// reach it too. Still written to the persisted preference, so the choice survives to the next visit.
const PANELS = [`files`, `changes`, `history`] as const;
const segment = computed<SidebarPanel>({
    get: () => {
        const asked = route.query[`panel`];
        return typeof asked === `string` && PANELS.includes(asked as SidebarPanel) ? (asked as SidebarPanel) : layout.sidebarPanel.value;
    },
    set: (value) => {
        layout.setSidebarPanel(value);
        // `files` is the bare address: naming the default would show up in every shared link.
        void router.replace({ query: { ...route.query, panel: value === `files` ? undefined : value } });
    },
});
// The Changes tab's chip: the count while there's work to review, then the outgoing mark, so a clean tree
// with commits to push doesn't read as empty.
const changesMark = computed(() => {
    const work = changes.outgoing.value;
    return changes.count.value > 0 || work === undefined ? {} : { mark: outgoingMark(work), markTitle: outgoingSummary(work) };
});
const segmentOptions = computed(() => [
    // Touch has no hover; `markTitle` reaches the reader via the pill's accessible name (nameOf), not a tooltip.
    { label: t(`shared.files`), value: `files` as const },
    { label: words.value.changes, value: `changes` as const, badge: changes.count.value, ...changesMark.value },
]);

// Same search state as desktop; match switches get their own row here, since a row is a better touch target.
const { filter, scope: searchScope, contentMode, textMode, options: search, results, clear: clearFilter } = useExplorerSearch();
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

// A folder the walk skipped (ignored, past budget, a lazy subtree) is listed on demand, and repaints on arrival.
keepListed(() => dir.value);
const children = computed(() => listingOf(dir.value) ?? []);
const listing = computed<readonly WorkspaceTreeEntry[]>(() => {
    // What this browser just wrote joins the list at the gesture, not a round trip later; the switches are the desktop's.
    const shown = withProvisionalEntries(dir.value, children.value).filter((node) => explorerShows(node, layout.explorerFilters.value));
    const query = filter.value.trim().toLowerCase();
    return query === `` ? shown : shown.filter((node) => node.name.toLowerCase().includes(query));
});
// Tooling entries the technical switch took out of this level, said on a chip so the list never reads as the folder.
const technicalCount = computed(() => technicalHidden(children.value, layout.explorerFilters.value));
// The top level waits on the tree itself, which a sandbox still waking holds back: "empty" is said only of a listing.
const dirLoading = computed(() => (dir.value === `` ? isLoading.value : lazyLoading.value.has(dir.value)));
// Entries the daemon's cap cut from the open dir's listing; 0, the common case, shows nothing.
const dirHidden = computed(() => hiddenIn(dir.value));

// The funnel's sheet (the desktop menu's rows), thumb-sized; stays open, since both repaint the list behind it.
const filterSheet = ref(false);

// The tree's own verbs over this screen's one folder, as the home has them: the same rules, rename and delete, with the
// long-press sheet for a menu. `rootEl` is where a clipboard write targets the visible window, not the opener's.
const rootEl = ref<HTMLElement>();
const { rules, selecting, inline, edits, deleting } = createFileVerbs({
    seams: fileVerbSeams(),
    byPath: entriesByPath,
    order: computed(() => listing.value.map((node) => node.path)),
    rootDir: () => dir.value,
    tree: () => listing.value,
    childrenOf: (folder) => listingOf(folder.path) ?? [],
    targetDir: () => dir.value,
    shows: (path) => parentDir(path) === dir.value,
    el: rootEl,
    emptyDirs: useEmptyDirs(() => store.barren.value),
    focusLead: async () => undefined,
    openCreated: (path) => openFile(path),
    rowActions: () => [],
    frame: () => ({}),
    // Said once the move lands, and named: on a phone a row changing its own name is easy to miss under a thumb.
    sayRenamed: true,
});
// A file still arriving is drawn but takes nothing, a folder still arriving drills in; an archive's contents are read-only.
const { pendingRow, pending, archived, writable } = rules;
const openEntry = (node: WorkspaceTreeEntry): void => {
    if (node.type === `dir` && !isLockedWorkspacePath(node.path) && !deadLink(node)) {
        openDir(node.path);
        return;
    }
    if (pending(node.path)) {
        return;
    }
    // A zip or tar drills in like the folder it holds; the daemon lists its contents on demand.
    if (opensAsFolder(node)) {
        openDir(node.path);
        return;
    }
    openFile(node.path);
};

// Long-press row actions (the ContextMenu equivalents).
const sheetEntry = ref<WorkspaceTreeEntry | undefined>(undefined);
// The tree's own naming field, in a box: what a commit writes, and that an empty or unchanged name writes nothing.
const { edit: renaming, draft: renameValue } = inline;

const renameField = ref<HTMLInputElement>();
let selectWholeName = false;
const startRename = (target: WorkspaceTreeEntry): void => {
    sheetEntry.value = undefined;
    edits.beginRename(target.path);
    // A name the tree would refuse to change (locked, still arriving) opens no box.
    selectWholeName = renaming.value.kind === `renaming`;
};
// Selected whole only as the box opens, so the first keystroke replaces the name; a later tap in the field places a
// caret instead. PrimeVue hands the box's focus to `[autofocus]`, which is why the field carries it.
const onRenameFocus = (): void => {
    if (!selectWholeName) {
        return;
    }
    selectWholeName = false;
    renameField.value?.select();
};
const confirmRename = (): void => void edits.endEdit(`commit`);
const cancelRename = (): void => void edits.endEdit(`cancel`);
// No confirm: it goes to the trash, and the receipt's Undo brings it back, which a thumb reaches as easily as a dialog.
const removeEntry = (target: WorkspaceTreeEntry): void => {
    sheetEntry.value = undefined;
    selecting.selectSingle(target.path);
    deleting.requestDelete();
};
const copyPath = (target: WorkspaceTreeEntry): void => {
    sheetEntry.value = undefined;
    // Reached through this view's root so a floating panel writes the focused window; unavailability is swallowed.
    void clipboardOf(rootEl.value)
        .writeText(target.path)
        .then(() => say(t(`workspace.fileVerbs.pathCopied`)))
        .catch(() => undefined);
};
// Streamed to disk by the browser, never held in the tab: a file as itself, a folder as one ZIP.
const download = (target: WorkspaceTreeEntry): void => {
    sheetEntry.value = undefined;
    void run(
        async () => {
            const archive = await downloadEntries([{ path: target.path, type: target.type === `dir` ? `dir` : `file` }]);
            if (archive !== undefined) {
                say(t(`workspace.fileVerbs.downloadingArchive`, { name: archive }));
            }
        },
        t(target.type === `dir` ? `workspace.fileVerbs.couldntDownloadThese` : `workspace.fileVerbs.couldntDownload`),
    );
};

// Upload (the drag-drop replacement): a picker FAB targeting the current directory, offered only where the member may
// change files.
const uploadsHere = computed(() => canWriteAt(dir.value));
const fileInput = ref<HTMLInputElement>();
const onPick = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    if (input.files !== null && input.files.length > 0 && uploadsHere.value) {
        void enqueue(dir.value, filesToEntries(input.files));
    }
    input.value = ``;
};
</script>

<template>
    <!-- Whose copy of the workspace this is; same tint the desktop wears, a fact about the view, not the form factor. -->
    <div ref="rootEl" class="relative flex h-full min-h-0 flex-col bg-canvas text-content" :class="{ 'ws-scoped': !isShared(workspaceView) }">
        <!-- Full-screen viewer: `?file=` (any kind) or `?diff=` (from Changes/History). Back is the OS gesture. -->
        <template v-if="openPath !== undefined || diffTab !== undefined">
            <!-- Same bar the desktop tab and agent review use, with the phone's back arrow in the lead slot. -->
            <DiffToolbar
                v-if="diffTab"
                :path="diffTab.label"
                :file="diffTab.path"
                :status="diffTab.status"
                :code="diffStat"
                :additions="diffTab.additions"
                :deletions="diffTab.deletions"
                class="bg-card"
            >
                <template #lead>
                    <button type="button" :class="ui.iconButton({ size: `xl` })" :aria-label="t(`ui.action.back`)" @click="router.back()">
                        <Icon name="arrow-left" class="text-lg" />
                    </button>
                </template>
            </DiffToolbar>
            <div v-else class="flex h-12 shrink-0 items-center gap-1 border-b border-line bg-card px-1">
                <button type="button" :class="ui.iconButton({ size: `xl` })" :aria-label="t(`ui.action.back`)" @click="router.back()">
                    <Icon name="arrow-left" class="text-lg" />
                </button>
                <span class="min-w-0 flex-1 truncate text-sm font-medium">{{ basename(openPath ?? "") }}</span>
                <WorkspaceScopeChip />
            </div>
            <div class="min-h-0 flex-1">
                <!-- While it is read, this file's diff as it last looked stands in, or the shared diff outline before it has been seen. -->
                <Await v-if="diffTab" :of="diff" :imprint="`diff:${diffTab.path}`" :label="t(`workspace.diffSkeleton.readingFile`)">
                    <template #default="{ data: shown }">
                        <!-- One box around whichever viewer FileDiffPane picks, so the diff's imprint has a root that stays put. -->
                        <div class="h-full">
                            <!-- Bytes, a patch, or two sides: FileDiffPane decides, as on desktop; an image stacks its sides on a phone. -->
                            <FileDiffPane
                                :key="shown.id"
                                :path="shown.path"
                                :before="shown.before"
                                :after="shown.after"
                                :binary="shown.binary"
                                :partial="shown.partial"
                                :before-raw="shown.beforeRaw"
                                :after-raw="shown.afterRaw"
                                @stat="setDiffStat"
                            />
                        </div>
                    </template>
                    <template #fallback><DiffSkeleton /></template>
                </Await>
                <FileViewer
                    v-else-if="openPath"
                    :path="openPath"
                    :meta="openMeta"
                    :line="openLine"
                    @gone="router.replace({ path: here(page.workspace()), query: route.query })"
                />
            </div>
        </template>

        <template v-else>
            <!-- What the screen is (back, Files | Changes) leads; its tools sit in one cluster at the far end. The row used to
                 hold seven presses and was 436px of content on a 390px phone, with Refresh past the right edge; it now holds
                 what is about the whole segment, and wraps the cluster under the switch rather than off the screen where a
                 larger text size still makes it outgrow the line. -->
            <div class="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-1 border-b border-line bg-card px-1.5 py-1.5">
                <button v-if="back" type="button" :class="ui.iconButton({ size: `xl` })" :aria-label="back.label" @click="back.go()">
                    <Icon name="arrow-left" class="text-lg" />
                </button>
                <SegmentedControl v-model="segment" size="sm" :options="segmentOptions" />
                <div class="ml-auto flex items-center gap-1">
                    <WorkspaceScopeChip />
                    <button
                        type="button"
                        :class="ui.iconButton({ on: segment === `history`, size: `xl` })"
                        :aria-pressed="segment === 'history'"
                        :aria-label="t(`workspace.workspaceMobile.restorePoints`)"
                        @click="segment = 'history'"
                    >
                        <Icon name="history" class="text-base" />
                    </button>
                    <BringProjectButton v-if="segment === 'files' && !contentMode" look="phone" @pick="fileInput?.click()" />
                    <!-- Changes' refresh only: the file list is pulled down to refresh (PullToRefresh, below), and Restore points
                         carries its own. In the Files segment this press re-read the tree, whatever the reader was looking at. -->
                    <button
                        v-if="segment === 'changes'"
                        type="button"
                        :class="ui.iconButton({ size: `xl` })"
                        @click="changes.refresh()"
                        :aria-label="t(`ui.action.refresh`)"
                        :disabled="changes.actionBusy.value || changes.fetching.value || changes.landing.value !== undefined"
                    >
                        <Icon name="refresh" class="text-base" :spin="changes.fetching.value || changes.actionBusy.value" />
                    </button>
                </div>
            </div>
            <NoticeStack :of="[actionError, treeNotice]" class="shrink-0 px-3 py-1.5" />

            <template v-if="segment === 'changes'">
                <SavePanel v-if="maker" :key="scopeKey(workspaceView)" @open-diff="openDiffNav" />
                <ReviewPanel v-else :key="scopeKey(workspaceView)" @open-diff="openDiffNav" />
            </template>
            <HistoryPanel v-else-if="segment === 'history'" @open-diff="openDiffNav" />

            <template v-else>
                <!-- Search: name filters the current directory instantly; content searches the daemon. -->
                <div class="flex shrink-0 items-center gap-1.5 px-2 py-1.5">
                    <SearchBar
                        v-model="filter"
                        variant="field"
                        clearable
                        :busy="contentMode && (searching || searchPending)"
                        :placeholder="contentMode ? t(`workspace.words.searchInFiles`) : t(`ui.action.filter`)"
                        :aria-label="contentMode ? t(`workspace.words.searchInFiles`) : t(`ui.action.filter`)"
                        class="min-w-0 flex-1"
                        @clear="clearFilter"
                    />
                    <SegmentedControl
                        v-model="searchScope"
                        size="xs"
                        :options="[
                            { label: t(`shared.name`), value: `name` },
                            { label: t(`workspace.words.text`), value: `text` },
                        ]"
                    />
                    <!-- The desktop funnel, thumb-sized, as a sheet not a menu, beside the field it narrows with: drill-down only,
                         content search has its own chips. Tinted while a switch hides something the folder holds. -->
                    <button
                        v-if="!contentMode"
                        type="button"
                        :class="ui.iconButton({ size: `xl` }, layout.showIgnored.value || layout.hideTests.value ? `text-link` : ``)"
                        :aria-label="t(`workspace.words.filterWhatExplorerLists`)"
                        @click="filterSheet = true"
                    >
                        <Icon name="filter" class="text-base" />
                    </button>
                </div>
                <!-- Files-to-include glob (VSCode grammar), the desktop field's twin, full width: a phone row is the only room. -->
                <div v-if="contentMode" class="shrink-0 px-2 pb-1.5">
                    <SearchBar
                        v-model="search.include.value"
                        variant="field"
                        clearable
                        icon="folder"
                        :placeholder="t(`workspace.words.filesToIncludeE`)"
                        :aria-label="t(`workspace.words.filesToInclude`)"
                    />
                </div>
                <!-- Same switches as the desktop field: the three change what a pattern means, Ignored changes what's searched. -->
                <div v-if="contentMode" class="flex shrink-0 items-center gap-1.5 px-2 pb-1.5">
                    <template v-if="textMode">
                        <button
                            v-for="toggle in matchToggles()"
                            :key="toggle.label"
                            type="button"
                            class="flex h-8 w-9 items-center justify-center rounded-lg font-mono text-xs leading-none text-muted transition-colors active:bg-overlay"
                            :class="{ 'bg-primary-600/20 text-link': toggle.state.value }"
                            :aria-pressed="toggle.state.value"
                            :aria-label="toggle.title"
                            @click="toggle.state.value = !toggle.state.value"
                        >
                            {{ toggle.label }}
                        </button>
                    </template>
                    <span class="flex-1"></span>
                    <button
                        type="button"
                        :class="ui.chip({ on: search.includeIgnored.value, size: `lg` }, `shrink-0 font-medium`)"
                        :aria-pressed="search.includeIgnored.value"
                        @click="search.includeIgnored.value = !search.includeIgnored.value"
                    >
                        <Icon :name="search.includeIgnored.value ? `eye` : `eye-slash`" class="text-2xs" />
                        {{ t(`workspace.workspaceMobile.ignored`) }}
                    </button>
                </div>

                <!-- Where we are, plus one-tap up; the OS back gesture also goes up. Up is absent at this screen's own
                     floor, since there is nothing above it to go to — but under a project the row stays, because the
                     chip naming the project and clearing it belongs on a bar with room for the name rather than in the
                     crowded row above, where a phone has no hover to read a truncated one from. -->
                <div
                    v-if="(dir !== workspaceDir || workspaceDir !== '') && !contentMode"
                    class="flex h-11 shrink-0 items-center gap-1 border-b border-line px-1 pr-2"
                >
                    <button
                        v-if="dir !== workspaceDir"
                        type="button"
                        :class="ui.iconButton({ size: `xl` })"
                        :aria-label="t(`workspace.workspaceMobile.upOneDirectory`)"
                        @click="openDir(parentDir(dir))"
                    >
                        <Icon name="arrow-left" class="text-base" />
                    </button>
                    <span class="min-w-0 flex-1 truncate px-1 text-sm font-medium">{{ dir === workspaceDir ? "" : dir }}</span>
                    <!-- Which project this screen is rooted at, and the way back to everything; absent on the whole tree. -->
                    <WorkspaceDirChip :compact="false" />
                </div>

                <!-- The match list scrolls itself; pulling it would refetch the tree, so pull-to-refresh stays on the listing. -->
                <!-- `open-match` reports peek vs keep; this view drops it, since there's no tab strip here to hold or promote a peek. -->
                <div v-if="contentMode" class="min-h-0 flex-1">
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
                        @open-match="(path, line) => openAtLine(path, line)"
                        @load-more="searchLoadMore"
                    />
                </div>
                <!-- Bare templates cannot wrap these rows; `v-for` belongs on the row itself. -->
                <PullToRefresh v-else :on-refresh="refetch">
                    <div class="pb-24">
                        <button
                            v-for="node in listing"
                            :key="node.path"
                            type="button"
                            class="flex min-h-12 w-full items-center gap-3 px-3 text-left transition-colors active:bg-overlay"
                            v-longpress="() => (sheetEntry = pending(node.path) ? undefined : node)"
                            @click="openEntry(node)"
                        >
                            <!-- Private rows are dimmed and open their explanatory tab. -->
                            <Icon
                                :name="isLockedWorkspacePath(node.path) ? 'lock' : iconForEntry(node.name, node.type)"
                                class="shrink-0 text-base"
                                :class="node.ignored || isLockedWorkspacePath(node.path) ? 'text-subtle' : 'text-muted'"
                            />
                            <span
                                class="min-w-0 flex-1 truncate text-sm"
                                :class="{
                                    'text-subtle': node.ignored || isLockedWorkspacePath(node.path) || deadLink(node) || pending(node.path),
                                }"
                                >{{ node.name }}</span
                            >
                            <!-- Still on its way in: sending, or on disk with the workspace listing yet to catch up. -->
                            <Icon
                                v-if="pendingRow(node.path)?.state === 'failed'"
                                name="exclamation-triangle"
                                aria-hidden="true"
                                class="shrink-0 text-xs text-danger"
                            />
                            <Icon
                                v-else-if="pending(node.path)"
                                name="spinner"
                                :spin="true"
                                aria-hidden="true"
                                class="shrink-0 text-xs text-subtle"
                            />
                            <!-- A symlink wears its target's icon; this marker shows it's a pointer. No hover, so the sheet says where. -->
                            <Icon
                                v-if="node.link !== undefined"
                                :name="node.link.state === undefined ? 'link' : 'link-broken'"
                                class="shrink-0 text-xs"
                                :class="node.link.state === undefined ? 'text-subtle' : 'text-warning'"
                            />
                            <!-- What the sandbox does with this entry (specialPaths.ts). No hover on touch, so the chip alone names it. -->
                            <StatusBadge
                                v-if="specialChip(node.path, words)"
                                :variant="specialChip(node.path, words)!.tone"
                                :icon="specialChip(node.path, words)?.icon"
                                :label="specialChip(node.path, words)?.label"
                                size="xs"
                                class="shrink-0"
                            />
                            <Icon
                                v-if="node.type === 'dir' && !isLockedWorkspacePath(node.path) && !deadLink(node)"
                                name="chevron-right"
                                class="shrink-0 text-xs text-subtle"
                            />
                        </button>
                        <p v-if="dirLoading && listing.length === 0" class="px-4 py-8 text-center text-xs text-subtle">
                            {{ t(`ui.status.loading`) }}
                        </p>
                        <p v-else-if="listing.length === 0" class="px-4 py-8 text-center text-xs text-subtle">
                            {{ filter ? t(`workspace.workspaceMobile.noMatchingEntries`) : t(`workspace.workspaceMobile.directoryEmpty`) }}
                        </p>
                        <p v-if="dirHidden > 0" class="px-4 py-2 text-center text-2xs text-subtle">
                            {{ t(`workspace.workspaceMobile.moreEntries`, { count: formatCount(dirHidden) }, dirHidden) }}
                        </p>
                        <!-- The technical switch's own receipt; a tap is the way back. -->
                        <button
                            v-if="technicalCount > 0 && !filter.trim()"
                            type="button"
                            class="w-full px-4 py-2 text-center text-2xs text-subtle active:text-content"
                            @click="layout.toggleHideTechnical()"
                        >
                            {{ t(`workspace.workspaceMobile.technicalHidden`, { count: technicalCount }, technicalCount) }}
                        </button>
                    </div>
                </PullToRefresh>

                <input ref="fileInput" type="file" multiple class="hidden" @change="onPick" />
                <FloatingAction
                    v-if="!contentMode && uploadsHere"
                    icon="upload"
                    :label="t(`workspace.workspaceMobile.uploadFilesHere`)"
                    @click="fileInput?.click()"
                />
            </template>
        </template>

        <!-- A checked row draws its mark; the gutter holds the space either way, so the label can't shift on flip. -->
        <BottomSheet v-model="filterSheet" :header="t(`workspace.words.filter`)">
            <div class="flex flex-col gap-0.5">
                <button
                    type="button"
                    class="flex h-12 items-center gap-3 rounded-lg px-3 text-left text-sm active:bg-overlay"
                    :aria-pressed="layout.showIgnored.value"
                    @click="layout.toggleShowIgnored()"
                >
                    <span class="flex w-4 shrink-0 justify-center">
                        <Icon v-show="layout.showIgnored.value" name="check" class="text-base text-muted" />
                    </span>
                    {{ t(`workspace.workspaceMobile.showIgnoredFiles`) }}
                </button>
                <button
                    type="button"
                    class="flex h-12 items-center gap-3 rounded-lg px-3 text-left text-sm active:bg-overlay"
                    :aria-pressed="layout.hideTests.value"
                    @click="layout.toggleHideTests()"
                >
                    <span class="flex w-4 shrink-0 justify-center">
                        <Icon v-show="layout.hideTests.value" name="check" class="text-base text-muted" />
                    </span>
                    {{ t(`workspace.workspaceMobile.hideTests`) }}
                </button>
                <button
                    type="button"
                    class="flex h-12 items-center gap-3 rounded-lg px-3 text-left text-sm active:bg-overlay"
                    :aria-pressed="layout.hideTechnical.value"
                    @click="layout.toggleHideTechnical()"
                >
                    <span class="flex w-4 shrink-0 justify-center">
                        <Icon v-show="layout.hideTechnical.value" name="check" class="text-base text-muted" />
                    </span>
                    {{ t(`workspace.workspaceMobile.hideTechnicalFiles`) }}
                </button>
            </div>
        </BottomSheet>

        <!-- Long-press row actions: the desktop tree's context menu, thumb-sized. -->
        <BottomSheet :model-value="sheetEntry !== undefined" @update:model-value="sheetEntry = undefined" :header="sheetEntry?.name">
            <div v-if="sheetEntry" class="flex flex-col gap-0.5">
                <button
                    type="button"
                    class="flex h-12 items-center gap-3 rounded-lg px-3 text-left text-sm active:bg-overlay"
                    @click="copyPath(sheetEntry)"
                >
                    <Icon name="copy" class="text-base text-muted" /> {{ t(`workspace.workspaceMobile.copyPath`) }}
                </button>
                <!-- Where a link points; no hover on a phone, so this sheet is the only place a row can say it. -->
                <p v-if="sheetEntry.link" class="flex min-h-12 items-start gap-3 px-3 py-3 text-sm text-muted">
                    <Icon :name="sheetEntry.link.state === undefined ? 'link' : 'link-broken'" class="shrink-0 text-base text-subtle" />
                    <span class="min-w-0 break-all"
                        >{{ t(`workspace.workspaceMobile.linkTo`) }} {{ sheetEntry.link.to
                        }}<template v-if="sheetEntry.link.state === 'broken'">{{ t(`workspace.workspaceMobile.nothing`) }}</template
                        ><template v-else-if="sheetEntry.link.state === 'outside'">{{
                            t(`workspace.workspaceMobile.outsideWorkspaceSandboxWont`)
                        }}</template>
                    </span>
                </p>
                <!-- Everything below Copy path is refused by the sandbox on a locked entry, so it gets the explanation instead. -->
                <p v-if="isLockedWorkspacePath(sheetEntry.path)" class="flex h-12 items-center gap-3 px-3 text-sm text-muted">
                    <Icon name="lock" class="text-base text-subtle" /> {{ t(`workspace.words.keptPrivateBySandbox`) }}
                </p>
                <template v-else>
                    <button
                        type="button"
                        class="flex h-12 items-center gap-3 rounded-lg px-3 text-left text-sm active:bg-overlay"
                        @click="download(sheetEntry)"
                    >
                        <Icon name="download" class="text-base text-muted" />
                        {{ sheetEntry.type === "dir" ? t(`workspace.entryMenu.downloadZip`) : t(`ui.action.download`) }}
                    </button>
                    <!-- Rename and Delete stay gated; Download and Copy path remain available. -->
                    <template v-if="writable(sheetEntry.path) && !archived(sheetEntry.path) && !holdsLockedWorkspacePath(sheetEntry.path)">
                        <button
                            type="button"
                            class="flex h-12 items-center gap-3 rounded-lg px-3 text-left text-sm active:bg-overlay"
                            @click="startRename(sheetEntry)"
                        >
                            <Icon name="pencil" class="text-base text-muted" /> {{ t(`ui.action.rename`) }}
                        </button>
                        <button
                            type="button"
                            class="flex h-12 items-center gap-3 rounded-lg px-3 text-left text-sm text-danger"
                            :class="toneHover(`danger`)"
                            @click="removeEntry(sheetEntry)"
                        >
                            <Icon name="trash" class="text-base" /> {{ t(`ui.action.delete`) }}
                        </button>
                    </template>
                    <p v-else-if="archived(sheetEntry.path)" class="flex h-12 items-center gap-3 px-3 text-sm text-subtle">
                        <Icon name="box" class="text-base text-subtle" /> {{ t(`workspace.words.insideArchiveExtractTo`) }}
                    </p>
                    <!-- Writable yet not offered: the entry holds the sandbox's settings, which stay where they are. -->
                    <p v-else-if="writable(sheetEntry.path)" class="flex h-12 items-center gap-3 px-3 text-sm text-subtle">
                        <Icon name="lock" class="text-base text-subtle" /> {{ t(`workspace.words.keptInPlaceBySandbox`) }}
                    </p>
                    <p v-else class="flex h-12 items-center gap-3 px-3 text-sm text-subtle">
                        <Icon name="lock" class="text-base text-subtle" /> {{ accessWords({ kind: `tier`, floor: `writer` }).note }}
                    </p>
                </template>
            </div>
        </BottomSheet>

        <Modal :open="renaming.kind === 'renaming'" size="sm" :header="t(`ui.action.rename`)" @update:open="cancelRename()">
            <input
                ref="renameField"
                v-model="renameValue"
                type="text"
                autofocus
                class="ui-field-box w-full"
                :aria-label="t(`ui.action.rename`)"
                @focus="onRenameFocus"
                @keydown.enter="confirmRename"
            />
            <template #footer>
                <Button :label="t(`ui.action.cancel`)" tier="quiet" @click="cancelRename()" />
                <Button tier="accent" :label="t(`ui.action.rename`)" @click="confirmRename" />
            </template>
        </Modal>
    </div>
</template>
