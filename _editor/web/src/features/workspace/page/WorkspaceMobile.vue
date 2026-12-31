<script setup lang="ts">
import { useLoaded } from "@intentic/extension-api";
import {
    type ActionItem,
    ActionSheet,
    Await,
    BottomSheet,
    Button,
    clipboardOf,
    FloatingAction,
    formatCount,
    Modal,
    type NoticeModel,
    NoticeStack,
    overlayBackSettled,
    PullToRefresh,
    SearchBar,
    SectionHeader,
    SegmentedControl,
    ui,
    usePageBack,
} from "@intentic/ui";
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { type SidebarPanel, useLayout } from "../../../workbench/window/useLayout";
import { reportOpenPath } from "../../../workbench/presence/usePresence";
import { useChangesChip, useChangesTab } from "./sidebarParts";
import { commonestLang } from "../changes/changeRows";
import { useDiffStat } from "../viewers/useDiffStat";
import { useChanges } from "../../../models/changes/useChanges";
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
import { embedded } from "../../../app/environments/nativeApp";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import DiffFileBar from "../../../components/DiffFileBar.vue";
import { holdsLockedWorkspacePath } from "@intentic/sandbox-contract/state/locked-folders";
import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { filesToEntries } from "../../../models/workspace/tree/dropEntries";
import { opensAsFolder } from "../../../models/workspace/files/archiveEntries";
import { archiveFormat } from "@intentic/sandbox-contract/formats/archives";
import { downloadEntries } from "../files/downloadEntries";
import { CHROME_SCOPE, contextTarget, HOISTED_CONTEXT } from "../files/viewerChrome";
import { byNewest } from "../home/homeOrder";
import { askAboutFile, canAskAboutFile } from "../../../models/fleet/askAboutFile";
import PhoneCrumbs from "./mobile/PhoneCrumbs.vue";
import { phoneFileActions } from "./mobile/phoneFileActions";
import PhoneFileRow from "./mobile/PhoneFileRow.vue";
import PhoneFileSheet from "./mobile/PhoneFileSheet.vue";
import PhoneFolderRows from "./mobile/PhoneFolderRows.vue";
import { useEditorWarmth } from "./mobile/useEditorWarmth";
import { useKeptPlace } from "./mobile/useKeptPlace";
import { nearFolder, usePhoneFind } from "./mobile/usePhoneFind";
import { withProvisionalEntries } from "../../../models/workspace/files/provisionalEntries";
import { explorerShows, technicalHidden } from "../explorer/explorerFilter";
import { deadLink } from "../explorer/tree/treeRows";
import { createFileVerbs } from "../explorer/tree/fileVerbs";
import { fileVerbSeams } from "../explorer/tree/fileVerbSeams";
import { useEmptyDirs } from "../explorer/useEmptyDirs";
import FileMissing from "../health/FileMissing.vue";
import { useGoneFile } from "./mobile/goneFile";
import FileViewer from "../viewers/FileViewer.vue";
import HistoryPanel from "../changes/history/HistoryPanel.vue";
import ReviewPanel from "../changes/ReviewPanel.vue";
import BringProjectModal from "../explorer/BringProjectModal.vue";
import { useBringProject } from "../explorer/useBringProject";
import WorkspaceEmptyState from "../explorer/WorkspaceEmptyState.vue";
import WorkspaceScopeChip from "../explorer/WorkspaceScopeChip.vue";
import DownloadsButton from "../downloads/DownloadsButton.vue";
import { isShared, scopeFields, scopeKey, workspaceAgent, workspaceDir, workspaceView } from "../../../app/workspaceScope";
import { withinScope } from "../../../app/projectScope";
import WorkspaceSearchResults from "../search/WorkspaceSearchResults.vue";
import { basename, parentDir } from "@intentic/ui/path";
import { useT } from "@intentic/ui/i18n";
import { turnPressed } from "@intentic/ui/motion";
import { accessWords } from "../../../client/sandbox/access/accessWords";
import { useTier } from "../../../client/sandbox/useTier";
import { useOwnBar } from "../../../app/environments/nativeBar";

// Drill-down file browser (one directory per screen), a search over the whole workspace by name or by text, the
// Changes/Restore Points panels, and a full-screen read-only viewer. Navigation state lives in the route (`?dir=`,
// `?find=`, `?file=`, `?diff=`), so OS back is up/close and deep links work. Of the desktop's verbs a phone gets the ones
// a thumb and a small screen are good for (mobile/phoneFileActions.ts), from a row's ⋯ or a long press, and from the
// open file's bar; a change to a file's contents is asked of an agent.

const t = useT();

const route = useRoute();
const router = useRouter();
const layout = useLayout();
// Published by the shell off the Menu (Files is not a tab); undefined on Review's own Changes panel.
const back = usePageBack();
// Every state of this screen opens with a row of its own that names it and goes back, so the app's bar gives way to it.
useOwnBar();
const words = useVocabulary();
const changes = useChanges(workspaceView);
const store = useWorkspaceTree();
const {
    entriesByPath,
    entry,
    listingOf,
    hiddenIn,
    keepListed,
    error,
    isLoading,
    hasSnapshot,
    tree,
    refetch,
    run,
    actionError,
    canWriteAt,
    lazyLoading,
} = store;
// The tree query reports a raw message; this view knows the user was trying to see their files.
const treeNotice = computed<NoticeModel | undefined>(() =>
    error.value === undefined ? undefined : { tone: `danger`, title: t(`workspace.workspaceMobile.couldntLoadFiles`), detail: error.value },
);
const { enqueue } = useUploadQueue();
const { say } = useNotifications();
// Open file lives in the URL, synced by useWorkspaceRoute; this view keeps only its own state (dir, diff).
const { tabs, activeId, activeTab, jumpIn, openFile, openAtLine, openDiff } = useWorkspaceTabs();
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
    void router.push({
        path: here(page.workspace()),
        query: { ...scopeFields(workspaceView.value), dir: path === workspaceDir.value ? undefined : path },
    });
};
// Up is back where the folder above is what lies behind this one, so going down and up again leaves no trail of folders
// for the phone's back to walk through a second time.
const upFrom = (path: string): void => {
    const above = parentDir(path);
    const behind = router.options.history.state[`back`];
    const target = router.resolve({
        path: here(page.workspace()),
        query: { ...scopeFields(workspaceView.value), dir: above === workspaceDir.value ? undefined : above },
    });
    if (behind === target.fullPath) {
        router.back();
        return;
    }
    openDir(above);
};
// A folder path means nothing under a different project root, so opening or clearing a project starts at its floor.
watch(workspaceDir, () => {
    if (typeof route.query[`dir`] === `string`) {
        void router.replace({ path: here(page.workspace()), query: scopeFields(workspaceView.value) });
    }
});
// A file is opened by its address, which the page follows (useWorkspaceRoute), so the screen turns from the list as it
// stands. Opened here first, the list was gone before the turn had its picture of it.
const fileAt = (path: string) => ({ path: here(page.workspace(path)), query: route.query });
const openMatch = async (path: string, line: number, match: Parameters<typeof openAtLine>[3]): Promise<void> => {
    await router.push(fileAt(path));
    openAtLine(path, line, `keep`, match);
};
const openDiffNav = (payload: DiffPayload, mode: OpenMode): void => {
    const show = (walk: typeof router.push): Promise<unknown> => {
        openDiff(payload, mode);
        return walk({ path: here(page.workspace()), query: { ...route.query, diff: activeId.value ?? undefined } });
    };
    // Stepping from one file to the next stays the one thing back leaves, for the list.
    void (diffTab.value === undefined ? show(router.push) : turnPressed(() => show(router.replace), { marks: false }));
};
// Raised by a press in a dialog over the diff, whose own way back has to be spent first.
const leaveDiff = async (): Promise<void> => {
    await nextTick();
    await overlayBackSettled();
    router.back();
};

// A reload can leave `?diff=` with no matching tab, since a diff lives only in the tabs singleton; that case
// drops the param. A step to the next file replaces the tab before the address names it, so the active one stands in.
const diffTab = computed(() => {
    const id = diffId.value;
    const tab = id === undefined ? undefined : (tabs.value.find((candidate) => candidate.id === id) ?? activeTab.value);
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
const { warmAtRest } = useEditorWarmth({
    open: openPath,
    diff: computed(() => diffTab.value?.path),
    lang: () => (segment.value === `changes` ? commonestLang(changes.repos.value) : undefined),
});
onMounted(() => rootEl.value?.addEventListener(`pointerdown`, warmAtRest, { passive: true }));

const openMeta = computed(() => entry(openPath.value));

const { missing, onGone } = useGoneFile(
    () => openPath.value,
    (path) => entry(path),
    (path) => void router.replace({ path: here(page.workspace()), query: { ...scopeFields(workspaceView.value), dir: path } }),
);
// What the missing file may have been, picked: in its place, so back does not stop at the one that is gone.
const openInstead = (path: string): void => void router.replace({ path: here(page.workspace(path)), query: route.query });

// Changes and History stay under what is read from them, so back finds the list as it was left: its place, its folds and
// the entry that was open. Not built behind a file opened by a link, which has no list to go back to.
const viewing = computed(() => openPath.value !== undefined || diffTab.value !== undefined);
const listed = ref(!viewing.value);
watch(viewing, (on) => {
    listed.value ||= !on;
});
const review = ref<InstanceType<typeof ReviewPanel>>();
const reading = computed(() => (diffTab.value === undefined ? undefined : review.value?.reading));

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
// The changes are a list of diffs to open, so the page need not be touched first.
watch(segment, (shown) => shown === `changes` && warmAtRest(), { immediate: true });
const changesChip = useChangesChip(changes);
const changesTab = useChangesTab(() => segment.value === `changes`);
const segmentOptions = computed(() => [
    // Touch has no hover; `markTitle` reaches the reader via the pill's accessible name (nameOf), not a tooltip.
    { label: t(`shared.files`), value: `files` as const },
    ...(changesTab.value ? [{ label: words.value.changes, value: `changes` as const, ...changesChip.value }] : []),
    { label: t(`workspace.historyPanel.title`), value: `history` as const },
]);

// Same search state as desktop; match switches get their own row here, since a row is a better touch target.
const explorerSearch = useExplorerSearch();
const { filter, scope: searchScope, contentMode, options: search, results } = explorerSearch;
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
    // Folders keep their place by name: they are where to go, not what arrived (homeOrder.ts).
    return layout.homeArrange.value === `date`
        ? [...shown.filter((node) => node.type === `dir`), ...shown.filter((node) => node.type === `file`).toSorted(byNewest)]
        : shown;
});
const newestFirst = computed(() => layout.homeArrange.value === `date`);
const toggleNewestFirst = (): void => {
    layout.homeArrange.value = newestFirst.value ? `kind` : `date`;
};
// Tooling entries the technical switch took out of this level, said on a chip so the list never reads as the folder.
const technicalCount = computed(() => technicalHidden(children.value, layout.explorerFilters.value));
// The top level waits on the tree itself, which a sandbox still waking holds back: "empty" is said only of a listing.
const dirLoading = computed(() => (dir.value === `` ? isLoading.value : lazyLoading.value.has(dir.value)));
// Entries the daemon's cap cut from the open dir's listing; 0, the common case, shows nothing.
const dirHidden = computed(() => hiddenIn(dir.value));
// Nothing in the workspace at all: every way to get work into it, as the desktop's pane shows.
const emptyWorkspace = computed(() => hasSnapshot.value && tree.value.length === 0);

// The search over the whole workspace the field opens (usePhoneFind.ts), and the match switches, folded away until asked
// for: with the keyboard up they left the matches three rows of the screen.
const {
    finding,
    typed,
    start: startFinding,
    leave: leaveFinding,
    rows: found,
    busy: findingBusy,
    error: findError,
} = usePhoneFind({
    search: explorerSearch,
    listing: () => listing.value,
    entryAt: entry,
    listingOf,
});
const field = ref<HTMLElement>();
watch(finding, (on) => {
    // Left by the phone's back, the field would keep the caret and the keyboard over the folder it returned to.
    if (!on && document.activeElement instanceof HTMLElement && field.value?.contains(document.activeElement) === true) {
        document.activeElement.blur();
    }
});
const onFindEnter = (event: KeyboardEvent): void => {
    // The answer is already on screen: the search key only puts the keyboard away from over it.
    if (event.target instanceof HTMLElement) {
        event.target.blur();
    }
};
const optionsOpen = ref(false);
const optionsOn = computed(
    () => matchToggles().some((toggle) => toggle.state.value) || search.includeIgnored.value || search.include.value.trim() !== ``,
);

// Each folder's list, and each search's, is come back to where it was left.
const list = ref<InstanceType<typeof PullToRefresh>>();
const matches = ref<InstanceType<typeof WorkspaceSearchResults>>();
const listEl = computed(() => (list.value?.$el instanceof HTMLElement ? list.value.$el : undefined));
const { onScroll: onListScroll, forget: forgetPlace } = useKeptPlace({
    scroller: () => (contentMode.value ? matches.value?.scroller : listEl.value),
    place: () => (finding.value ? `${searchScope.value}:${filter.value}` : `dir:${dir.value}`),
    ready: () => (contentMode.value ? searchGroups.value.length : finding.value ? found.value.length : listing.value.length) > 0,
});

// The funnel's sheet (the desktop menu's rows), thumb-sized; stays open, since both repaint the list behind it.
const filterSheet = ref(false);

// The tree's own verbs over this screen's one folder, as the home has them: the same rules, rename and delete, with the
// long-press sheet for a menu. `rootEl` is where a clipboard write targets the visible window, not the opener's.
const rootEl = ref<HTMLElement>();
const seams = fileVerbSeams();
const { rules, selecting, inline, edits, deleting, transfer } = createFileVerbs({
    seams,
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
const arrivingOf = (path: string): `coming` | `failed` | undefined =>
    pending(path) ? (pendingRow(path)?.state === `failed` ? `failed` : `coming`) : undefined;
const openEntry = (node: WorkspaceTreeEntry): void => {
    // Gone down into, a folder is read from its top, wherever it was left the last time.
    forgetPlace(`dir:${node.path}`);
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
    void router.push(fileAt(node.path));
};

// The tree's own naming field, in a box: what a commit writes, and that an empty or unchanged name writes nothing. A new
// folder is named in the same box, refused as it is typed.
const { edit: naming, draft: nameValue, createError } = inline;
const nameTitle = computed(() => (naming.value.kind === `creating` ? t(`workspace.entryMenu.newFolder`) : t(`ui.action.rename`)));

const nameField = ref<HTMLInputElement>();
let selectWholeName = false;
const startRename = (path: string): void => {
    edits.beginRename(path);
    // A name the tree would refuse to change (locked, still arriving) opens no box.
    selectWholeName = naming.value.kind === `renaming`;
};
// Selected whole only as the box opens, so the first keystroke replaces the name; a later tap in the field places a
// caret instead. PrimeVue hands the box's focus to `[autofocus]`, which is why the field carries it.
const onNameFocus = (): void => {
    if (!selectWholeName) {
        return;
    }
    selectWholeName = false;
    nameField.value?.select();
};
const confirmName = (): void => void edits.endEdit(`commit`);
const cancelName = (): void => void edits.endEdit(`cancel`);

// ---- what can be done with a file ----
// Through this view's root, so a floating panel writes the focused window's clipboard; unavailability is swallowed.
const copyText = (text: string, said: string): void =>
    void clipboardOf(rootEl.value)
        .writeText(text)
        .then(() => say(said))
        .catch(() => undefined);
// Streamed to disk by the browser, never held in the tab: a file as itself, a folder as one ZIP. The app saves it out of
// sight, so there the file is named as it starts, as a ZIP is everywhere (it starts once the daemon has walked it).
const download = (target: WorkspaceTreeEntry): void =>
    void run(
        async () => {
            const archive = await downloadEntries([{ path: target.path, type: target.type === `dir` ? `dir` : `file` }]);
            const name = archive ?? (embedded() ? target.name : undefined);
            if (name !== undefined) {
                say(t(`workspace.fileVerbs.downloadingArchive`, { name }));
            }
        },
        t(target.type === `dir` ? `workspace.fileVerbs.couldntDownloadThese` : `workspace.fileVerbs.couldntDownload`),
    );
// No confirm: it goes to the trash, and the receipt's Undo brings it back, which a thumb reaches as easily as a dialog.
// An open file's viewer is left first, so back never returns to a file that is no longer there.
const removeEntry = (target: WorkspaceTreeEntry): void => {
    if (openPath.value === target.path) {
        router.back();
    }
    selecting.selectSingle(target.path);
    deleting.requestDelete();
};

const viewer = ref<InstanceType<typeof FileViewer>>();
const { canDrive, canWrite } = useTier();
// The sheet keeps what it was opened on while it slides away; `sheetOpen` alone says whether it is up.
const sheetEntry = ref<WorkspaceTreeEntry>();
const sheetFrom = ref<HTMLElement>();
const sheetOpen = ref(false);
const openSheet = (target: WorkspaceTreeEntry, from: HTMLElement): void => {
    sheetEntry.value = target;
    sheetFrom.value = from;
    sheetOpen.value = true;
};
const openFileSheet = (event: MouseEvent): void => {
    const path = openPath.value;
    if (path !== undefined && event.currentTarget instanceof HTMLElement) {
        openSheet(openMeta.value ?? { name: basename(path), path, type: `file` }, event.currentTarget);
    }
};
const sheetActions = computed<readonly ActionItem[]>(() => {
    const target = sheetEntry.value;
    if (target === undefined) {
        return [];
    }
    const { path } = target;
    const inView = openPath.value === path ? viewer.value : undefined;
    const contents = inView?.contents;
    return phoneFileActions({
        entry: target,
        locked: isLockedWorkspacePath(path),
        changeable: writable(path) && !archived(path) && !holdsLockedWorkspacePath(path),
        verbs: {
            ask: canDrive.value && canAskAboutFile() ? () => askAboutFile(path) : undefined,
            send: seams.send?.([{ path, type: target.type === `dir` ? `dir` : `file`, size: target.size }], !archived(path) && canWrite.value),
            install: target.type === `file` && !archived(path) ? seams.install?.(path) : undefined,
            download: () => download(target),
            copyContents: contents === undefined ? undefined : () => copyText(contents, t(`ui.action.copied`)),
            print: inView?.print,
            asText: inView?.asText,
            comments:
                inView?.commented === true ? { hidden: layout.hideFileComments.value, toggle: () => layout.toggleHideFileComments() } : undefined,
            showInFolder: finding.value || parentDir(path) !== dir.value ? () => openDir(parentDir(path)) : undefined,
            extract: target.type === `file` && archiveFormat(target.name) !== undefined ? () => void transfer.extract(path) : undefined,
            rename: () => startRename(path),
            copyPath: () => copyText(path, t(`workspace.fileVerbs.pathCopied`)),
            remove: () => removeEntry(target),
        },
    });
});
// Why Rename and Delete are missing, where they are: private to the sandbox, an archive's insides, a folder holding the
// sandbox's settings, or a place this member may not change.
const sheetHeld = computed(() => {
    const path = sheetEntry.value?.path;
    if (path === undefined) {
        return undefined;
    }
    if (isLockedWorkspacePath(path)) {
        return { icon: `lock`, words: t(`workspace.words.keptPrivateBySandbox`) } as const;
    }
    if (archived(path)) {
        return { icon: `archive`, words: t(`workspace.words.insideArchiveExtractTo`) } as const;
    }
    if (!writable(path)) {
        return { icon: `lock`, words: accessWords({ kind: `tier`, floor: `writer` }).note } as const;
    }
    return holdsLockedWorkspacePath(path) ? ({ icon: `lock`, words: t(`workspace.words.keptInPlaceBySandbox`) } as const) : undefined;
});

// The open file's bar holds its name and the ways to read it; the viewer hangs those there (viewerChrome.ts).
provide(HOISTED_CONTEXT, true);
provide(CHROME_SCOPE, `main`);
const openFolder = computed(() => parentDir(openPath.value ?? ``));

// ---- what can be put here ----
// The drag-and-drop replacement: one press for everything that adds to the open folder, offered only where the member may
// change files.
const addsHere = computed(() => canWriteAt(dir.value) && !rules.archiveDir(dir.value));
const fileInput = ref<HTMLInputElement>();
const onPick = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    if (input.files !== null && input.files.length > 0 && addsHere.value) {
        void enqueue(dir.value, filesToEntries(input.files));
    }
    input.value = ``;
};
const { show: bringProject } = useBringProject();
const addOpen = ref(false);
const addFrom = ref<HTMLElement>();
const openAdd = (event: MouseEvent): void => {
    addFrom.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : rootEl.value;
    addOpen.value = true;
};
const addActions = computed<readonly ActionItem[]>(() => [
    { id: `upload`, label: t(`workspace.workspaceMobile.uploadFilesHere`), icon: `upload`, run: () => fileInput.value?.click() },
    { id: `folder`, label: t(`workspace.entryMenu.newFolder`), icon: `folder`, run: () => edits.beginCreate(dir.value, `dir`) },
    // A project lands at the workspace's root, whatever folder is open.
    ...(canWriteAt(``)
        ? [{ id: `project`, label: t(`workspace.bringProject.title`), icon: `arrow-down-left` as const, run: () => bringProject() }]
        : []),
]);
</script>

<template>
    <!-- Whose copy of the workspace this is; same tint the desktop wears, a fact about the view, not the form factor. -->
    <div ref="rootEl" class="relative flex h-full min-h-0 flex-col bg-canvas text-content" :class="{ 'ws-scoped': !isShared(workspaceView) }">
        <!-- Full-screen viewer: `?file=` (any kind) or `?diff=` (from Changes/History). Back is the OS gesture. -->
        <template v-if="viewing">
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
            <!-- One bar: the file, the folder it is in, how it is read (the viewer hangs those presses here), and everything
                 else behind the ⋯, in words. -->
            <div v-else class="flex min-h-12 shrink-0 items-center gap-1 border-b border-line bg-card px-1">
                <button type="button" :class="ui.iconButton({ size: `xl` })" :aria-label="t(`ui.action.back`)" @click="router.back()">
                    <Icon name="arrow-left" class="text-lg" />
                </button>
                <div class="min-w-0 flex-1">
                    <p class="truncate text-sm font-medium">{{ basename(openPath ?? "") }}</p>
                    <p v-if="openFolder" class="truncate text-2xs text-subtle">{{ nearFolder(openFolder) }}</p>
                </div>
                <div :id="contextTarget(`main`)" class="flex min-w-0 shrink items-center"></div>
                <!-- Only where the file is another copy's: that is worth saying over it. The shared workspace is where files are. -->
                <WorkspaceScopeChip v-if="!isShared(workspaceView)" />
                <button
                    type="button"
                    :class="ui.iconButton({ size: `xl` })"
                    :aria-label="t(`chat.chatTurnDeliverables.moreFor`, { name: basename(openPath ?? ``) })"
                    aria-haspopup="menu"
                    @click="openFileSheet"
                >
                    <Icon name="ellipsis" class="text-lg" />
                </button>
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
                <FileMissing v-else-if="missing" :reference="missing" :agent="workspaceAgent" gone class="h-full" @pick="openInstead" />
                <FileViewer
                    v-else-if="openPath"
                    ref="viewer"
                    actions-elsewhere
                    :path="openPath"
                    :meta="openMeta"
                    :line="jumpIn(openPath)"
                    @gone="onGone"
                />
            </div>
            <DiffFileBar v-if="reading && reading.total > 0" :index="reading.index" :total="reading.total" @step="reading.step">
                <Button v-if="reading.verb" size="small" tier="boring" thumb :disabled="reading.verb.busy" v-action="reading.verb.run">
                    <Icon :name="reading.verb.icon" />{{ reading.verb.label }}
                </Button>
                <button
                    v-if="reading.discard"
                    type="button"
                    :class="ui.iconButton({ size: `xl` }, `disabled:opacity-40`)"
                    :disabled="reading.discard.busy"
                    :aria-label="t(`ui.action.discard`)"
                    @click="reading.discard.run()"
                >
                    <Icon name="trash" class="text-base" />
                </button>
            </DiffFileBar>
        </template>

        <template v-else>
            <!-- What the screen is (back, and which of the three lists) leads, and whose copy it is ends the row, wrapping under
                 the switch where a larger text size outgrows the line. Each list is pulled down to refresh. -->
            <div class="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-1 border-b border-line bg-card px-1.5 py-1.5">
                <button v-if="back" type="button" :class="ui.iconButton({ size: `xl` })" :aria-label="back.label" @click="back.go()">
                    <Icon name="arrow-left" class="text-lg" />
                </button>
                <SegmentedControl v-model="segment" size="sm" :options="segmentOptions" turns />
                <div class="ml-auto flex items-center gap-1"><DownloadsButton size="xl" /><WorkspaceScopeChip /></div>
            </div>
            <NoticeStack :of="[actionError, treeNotice]" class="shrink-0 px-3 py-1.5" />
        </template>

        <template v-if="segment !== 'files'">
            <template v-if="listed">
                <ReviewPanel
                    v-if="segment === 'changes'"
                    v-show="!viewing"
                    ref="review"
                    :key="scopeKey(workspaceView)"
                    :covered="viewing"
                    @open-diff="openDiffNav"
                    @close-diff="leaveDiff"
                />
                <HistoryPanel v-else v-show="!viewing" @open-diff="openDiffNav" />
            </template>
        </template>
        <template v-else-if="!viewing">
            <!-- One field: pressed, it opens the search over the whole workspace, by name or by text. -->
            <div ref="field" class="flex shrink-0 items-center gap-1.5 px-2 py-1.5">
                <button
                    v-if="finding"
                    type="button"
                    :class="ui.iconButton({ size: `xl` }, `-mx-1`)"
                    :aria-label="t(`ui.action.back`)"
                    @click="leaveFinding()"
                >
                    <Icon name="arrow-left" class="text-base" />
                </button>
                <SearchBar
                    v-model="filter"
                    variant="field"
                    clearable
                    :busy="contentMode ? searching || searchPending : findingBusy"
                    :placeholder="contentMode ? t(`workspace.words.searchInFiles`) : t(`workspace.workspaceMobile.findFile`)"
                    :aria-label="contentMode ? t(`workspace.words.searchInFiles`) : t(`workspace.workspaceMobile.findFile`)"
                    class="min-w-0 flex-1"
                    @focus="startFinding()"
                    @click="startFinding()"
                    @keydown.enter="onFindEnter"
                >
                    <template v-if="contentMode" #controls>
                        <button
                            type="button"
                            :class="ui.iconButton({ size: `lg`, on: optionsOpen }, optionsOn ? `text-link` : ``)"
                            :aria-label="t(`workspace.workspaceMobile.searchOptions`)"
                            :aria-expanded="optionsOpen"
                            @click="optionsOpen = !optionsOpen"
                        >
                            <Icon name="sliders-h" class="text-sm" />
                        </button>
                    </template>
                </SearchBar>
                <SegmentedControl
                    v-if="finding"
                    v-model="searchScope"
                    size="xs"
                    :options="[
                        { label: t(`shared.name`), value: `name` },
                        { label: t(`workspace.words.text`), value: `text` },
                    ]"
                />
                <!-- What this list leaves out and how it is ordered; a search has its own switches. Tinted while something the
                     folder holds is hidden. -->
                <button
                    v-else
                    type="button"
                    :class="ui.iconButton({ size: `xl` }, layout.showIgnored.value || layout.hideTests.value ? `text-link` : ``)"
                    :aria-label="t(`workspace.words.filterWhatExplorerLists`)"
                    @click="filterSheet = true"
                >
                    <Icon name="filter" class="text-base" />
                </button>
            </div>
            <!-- Files-to-include glob (VSCode grammar), the desktop field's twin, full width: a phone row is the only room. -->
            <div v-if="contentMode && optionsOpen" class="shrink-0 px-2 pb-1.5">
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
            <div v-if="contentMode && optionsOpen" class="flex shrink-0 items-center gap-1.5 px-2 pb-1.5">
                <button
                    v-for="toggle in matchToggles()"
                    :key="toggle.label"
                    type="button"
                    :class="ui.iconButton({ size: `lg`, on: toggle.state.value }, `font-mono text-xs leading-none`)"
                    :aria-pressed="toggle.state.value"
                    :aria-label="toggle.title"
                    @click="toggle.state.value = !toggle.state.value"
                >
                    {{ toggle.label }}
                </button>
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

            <!-- Where we are. Absent at this screen's own floor, since there is nothing above it to go to; but under a
                 project the row stays, for the chip that names it and leads back to everything. -->
            <PhoneCrumbs
                v-if="!finding && (dir !== workspaceDir || workspaceDir !== '')"
                :dir="dir"
                :root="workspaceDir"
                @up="upFrom(dir)"
                @open="openDir"
            />

            <!-- The match list scrolls itself; pulling it would refetch the tree, so pull-to-refresh stays on the listing. -->
            <!-- `open-match` reports peek vs keep; this view drops it, since there's no tab strip here to hold or promote a peek. -->
            <div v-if="contentMode" class="min-h-0 flex-1" @scroll.capture.passive="onListScroll">
                <WorkspaceSearchResults
                    ref="matches"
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
                    @open-match="(path, line, _mode, match) => openMatch(path, line, match)"
                    @load-more="searchLoadMore"
                />
            </div>
            <WorkspaceEmptyState v-else-if="emptyWorkspace && !finding" class="min-h-0 flex-1" @pick="fileInput?.click()" />
            <PullToRefresh v-else ref="list" :on-refresh="refetch" @scroll.passive="onListScroll">
                <!-- Found by name, or, with nothing typed, opened lately. -->
                <div v-if="finding" class="pb-6">
                    <SectionHeader
                        v-if="!typed && found.length > 0"
                        :label="t(`shell.quickOpen.recentlyOpened`)"
                        density="dense"
                        class="px-3 pt-1.5"
                    />
                    <PhoneFileRow
                        v-for="{ node, where } in found"
                        :key="node.path"
                        :node="node"
                        :where="where"
                        :arriving="arrivingOf(node.path)"
                        @open="openEntry(node)"
                        @more="(from) => openSheet(node, from)"
                    />
                    <p v-if="findError" class="px-4 py-8 text-center text-xs text-danger">{{ findError }}</p>
                    <p v-else-if="found.length === 0 && findingBusy" class="px-4 py-8 text-center text-xs text-subtle">
                        {{ t(`ui.status.loading`) }}
                    </p>
                    <p v-else-if="found.length === 0" class="px-4 py-8 text-center text-xs text-subtle">
                        {{ typed ? t(`workspace.workspaceMobile.noMatchingEntries`) : t(`local.quickOpen.typeFileName`) }}
                    </p>
                </div>
                <div v-else class="pb-24">
                    <PhoneFolderRows :nodes="listing" :scroller="listEl" :arriving-of="arrivingOf" @open="openEntry" @more="openSheet" />
                    <p v-if="dirLoading && listing.length === 0" class="px-4 py-8 text-center text-xs text-subtle">
                        {{ t(`ui.status.loading`) }}
                    </p>
                    <p v-else-if="listing.length === 0" class="px-4 py-8 text-center text-xs text-subtle">
                        {{ t(`workspace.workspaceMobile.directoryEmpty`) }}
                    </p>
                    <p v-if="dirHidden > 0" class="px-4 py-2 text-center text-2xs text-subtle">
                        {{ t(`workspace.workspaceMobile.moreEntries`, { count: formatCount(dirHidden) }, dirHidden) }}
                    </p>
                    <!-- The technical switch's own receipt; a tap is the way back. -->
                    <button
                        v-if="technicalCount > 0"
                        type="button"
                        class="min-h-11 w-full px-4 py-2 text-center text-2xs text-subtle active:text-content"
                        @click="layout.toggleHideTechnical()"
                    >
                        {{ t(`workspace.workspaceMobile.technicalHidden`, { count: technicalCount }, technicalCount) }}
                    </button>
                </div>
            </PullToRefresh>

            <input ref="fileInput" type="file" multiple class="hidden" @change="onPick" />
            <FloatingAction
                v-if="!finding && !emptyWorkspace && addsHere"
                icon="plus"
                :label="t(`workspace.workspaceMobile.addHere`)"
                @click="openAdd"
            />
        </template>

        <!-- A checked row draws its mark; the gutter holds the space either way, so the label can't shift on flip. -->
        <BottomSheet v-model="filterSheet" :header="t(`workspace.words.filter`)">
            <div class="flex flex-col gap-0.5">
                <button
                    type="button"
                    :class="ui.menuRow({ size: `lg` })"
                    :aria-pressed="newestFirst"
                    @click="toggleNewestFirst()"
                >
                    <span class="flex w-4 shrink-0 justify-center">
                        <Icon v-show="newestFirst" name="check" class="text-base text-muted" />
                    </span>
                    {{ t(`workspace.workspaceMobile.newestFirst`) }}
                </button>
                <button
                    type="button"
                    :class="ui.menuRow({ size: `lg` })"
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
                    :class="ui.menuRow({ size: `lg` })"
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
                    :class="ui.menuRow({ size: `lg` })"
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

        <PhoneFileSheet v-model="sheetOpen" :entry="sheetEntry" :actions="sheetActions" :held="sheetHeld" :from="sheetFrom" />
        <ActionSheet v-model="addOpen" :actions="addActions" :from="addFrom" />
        <BringProjectModal @pick="fileInput?.click()" />

        <Modal :open="naming.kind !== 'idle'" size="sm" :header="nameTitle" @update:open="cancelName()">
            <input
                ref="nameField"
                v-model="nameValue"
                type="text"
                autofocus
                class="ui-field-box w-full"
                :class="{ 'ui-field-error-box': createError !== undefined }"
                :aria-label="naming.kind === 'creating' ? t(`workspace.words.newFolderName`) : t(`ui.action.rename`)"
                :aria-invalid="createError !== undefined"
                @focus="onNameFocus"
                @keydown.enter="confirmName"
            />
            <span v-if="createError" class="ui-field-error mt-1.5">{{ createError }}</span>
            <template #footer>
                <Button :label="t(`ui.action.cancel`)" tier="quiet" @click="cancelName()" />
                <Button
                    tier="accent"
                    :label="naming.kind === 'creating' ? t(`ui.action.create`) : t(`ui.action.rename`)"
                    :disabled="createError !== undefined"
                    @click="confirmName"
                />
            </template>
        </Modal>
    </div>
</template>
