<script setup lang="ts">
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import {
    Button,
    ContextMenu,
    DropZone,
    INDEX_WIDTH,
    INDEX_WIDTH_CSS,
    indexWidth,
    MAX_INDEX_WIDTH,
    MIN_INDEX_WIDTH,
    ResizeSeam,
    SegmentedControl,
    SideColumn,
    Stage,
    type Tip,
    ui,
    useNarrow,
} from "@intentic/ui";
import type { Disposable } from "@intentic/extension-api";
import type { MenuItem } from "primevue/menuitem";
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from "vue";
import { type BuiltinCommand, registerBuiltin } from "../../../workbench/commands/builtinCommands";
import { commandShortcut, type CommandRegistration } from "../../../workbench/commands/useCommands";
import { fileTabMenu, type TabStripActions, tabStripMenu } from "../../../workbench/commands/tabMenu";
import { publishContextKey } from "../../../workbench/commands/contextKeys";
import { fileUndoable } from "../../../models/workspace/tree/deleteUndo";
import { UNDO_DELETE, useDeleteUndo } from "../explorer/undo/useDeleteUndo";
import { useAudience } from "../../../app/useAudience";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { useCapabilities } from "../../../models/capabilities/useCapabilities";
import { usePanels } from "../../../models/extensions/usePanels";
import { roleStartDirs } from "../../../models/sandbox/roles/roleRules";
import { useRoles } from "../../../models/sandbox/roles/useRoles";
import { useRepoChecks } from "../../../models/sandbox/environment/useRepoChecks";
import { lensRoleId } from "../directory-ui/roleReach";
import { useLensTip } from "../directory-ui/useLensTip";
import { isShared, scopeKey, workspaceDir, workspaceView } from "../../../app/workspaceScope";
import { projectScope, setProjectScope } from "../../../app/projectScope";
import { useRepos } from "../../../models/workspace/tree/useRepos";
import { type ProjectFocus, projectIdsOf } from "../explorer/projectFocus";
import { detectActivations } from "../../../workbench/views/registry";
import { warmMonaco } from "../files/useMonaco";
import { DEFAULT_SIDE_PANE_WIDTH, MIN_PANE_PX, STRIP_PX, useLayout } from "../../../workbench/window/useLayout";
import { toAppPx, toScreenPx, uiLength } from "../../../workbench/window/uiScale";
import { reportOpenPath } from "../../../workbench/presence/usePresence";
import { useSidebarParts } from "./sidebarParts";
import { useChanges } from "../../../models/changes/useChanges";
import { useUploadQueue } from "../files/upload/useUploadQueue";
import { useWorkspaceRoute } from "../health/useWorkspaceRoute";
import { useExplorerSearch } from "../search/useExplorerSearch";
import CloseGuardDialog from "../tabs/CloseGuardDialog.vue";
import { useCloseGuard } from "../tabs/useCloseGuard";
import { useWorkspaceTabs } from "../../../models/workspace/tabs/useWorkspaceTabs";
import { useWorkspaceTree } from "../../../models/workspace/tree/useWorkspaceTree";
import { opensAsFolder } from "../../../models/workspace/files/archiveEntries";
import { HOME_DIR_ACTIONS, HOME_SEARCH, useHome } from "../../../models/workspace/home/useHome";
import { useRootDrop } from "../explorer/transfer/useRootDrop";
import EntryDragGhost from "../explorer/transfer/EntryDragGhost.vue";
import MoveConflictDialog from "../explorer/transfer/MoveConflictDialog.vue";
import { filesToEntries } from "../../../models/workspace/tree/dropEntries";
import DirectoryChecks from "../directory-ui/DirectoryChecks.vue";
import { useRunTargets } from "../../../models/runs/useRunTargets";
import { runViewLink } from "../../../models/runs/runView";
import { RouterLink, useRoute, useRouter } from "vue-router";
import DirectoryRoles from "../directory-ui/DirectoryRoles.vue";
import EditorPane from "../files/EditorPane.vue";
import HistoryPanel from "../changes/history/HistoryPanel.vue";
import ReviewPanel from "../changes/ReviewPanel.vue";
import WorkspaceDirChip from "../explorer/WorkspaceDirChip.vue";
import WorkspaceScopeNote from "../explorer/WorkspaceScopeNote.vue";
import WorkspaceScopeChip from "../explorer/WorkspaceScopeChip.vue";
import DownloadsButton from "../downloads/DownloadsButton.vue";
import { useExplorerBar } from "../search/explorerBar";
import ExplorerSearchBar from "../search/ExplorerSearchBar.vue";
import BringProjectModal from "../explorer/BringProjectModal.vue";
import WorkspaceSearchResults from "../search/WorkspaceSearchResults.vue";
import WorkspaceTree from "../explorer/WorkspaceTree.vue";
import { type RowAction, rowActionsFor } from "../explorer/rowActions";
import { paneOf } from "../../../models/workspace/tabs/workspaceTabs";
import { HOISTED_CONTEXT } from "../files/viewerChrome";
import { useT } from "@intentic/ui/i18n";
import { turnPressed } from "@intentic/ui/motion";

// Full-height explorer + viewer of the /work filesystem the agent sees, read directly from the sandbox daemon.
// Read-only: editing happens via the agent in chat. The bottom terminal panel belongs to the shell
// (sandbox-global); this view owns no control for it.

const t = useT();
const router = useRouter();
const { undoStep } = useDeleteUndo();

const layout = useLayout();
const { maker } = useAudience();
const words = useVocabulary();
const treeStore = useWorkspaceTree();
const {
    tree,
    barren,
    listingOf,
    hiddenIn,
    keepListed,
    error,
    hasSnapshot,
    isLoading,
    refetch,
    expanded,
    collapseAll,
    run,
    busy,
    actionError,
    canWriteAt,
} = treeStore;

// The tree the explorer draws: the whole workspace, or one folder's contents when rooted there (workspaceDir).
const scopedTree = computed(() => listingOf(workspaceDir.value) ?? []);
// The project scope is chosen here, from a repository's own row: the right-click menu narrows to it, the background's
// widens back (explorer/projectFocus.ts). Every repository the daemon found, not just the open project's.
const { all: allRepos } = useRepos();
const projectFocus = computed<ProjectFocus>(() => ({ projects: projectIdsOf(allRepos.value), current: projectScope.value, focus: setProjectScope }));
keepListed(() => workspaceDir.value);
const scopedRootHidden = computed(() => hiddenIn(workspaceDir.value));
const scopedBarren = computed(() =>
    workspaceDir.value === `` ? barren.value : barren.value.filter((path) => path.startsWith(`${workspaceDir.value}/`)),
);
const { enqueue } = useUploadQueue();
const changes = useChanges(workspaceView);

const openReview = (): void => layout.setSidebarPanel(`changes`);
// `?panel=changes` (or history) opens that panel, as the phone's address does (WorkspaceMobile.vue): the attention list's
// "Not backed up" row leads here. Read once and dropped, since the panel itself is a kept preference on a desktop.
const route = useRoute();
watch(
    () => route.query[`panel`],
    (asked) => {
        if (asked === `changes` || asked === `history`) {
            layout.setSidebarPanel(asked);
            void router.replace({ query: { ...route.query, panel: undefined } });
        }
    },
    { immediate: true },
);

// This view's bar carries the file's context, so breadcrumb and viewer ride the tab row, not their own band.
provide(HOISTED_CONTEXT, true);

// An archived agent's checkout is gone; every pane fails for the same reason, said once here, not three times.
const scopeBroken = computed(() => !isShared(workspaceView.value) && error.value !== undefined);

// The head's parts and its one refresh (sidebarParts.ts); the restore points' list is the panel's, reached through its ref.
const historyPanel = ref<InstanceType<typeof HistoryPanel>>();
const { sidebarMode, sidebarModeOptions, partRefresh } = useSidebarParts({ changes, refetchTree: refetch, treeLoading: isLoading, history: historyPanel });

// State for the search box; the funnel beside it holds what the list leaves out (tree's Name, search's text).
const explorerSearch = useExplorerSearch({ kept: true });
const { filter, scope: searchScope, contentMode, results, clear: clearFilter } = explorerSearch;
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
// Tabs live in the useWorkspaceTabs singleton to survive navigation; this component owns closing and cleanup.
const {
    tabs,
    activeId,
    activeTab,
    openFile,
    openAtLine,
    openDiff,
    openDirectory,
    openDocument,
    selectTab,
    deselect,
    keepTab,
    closedTabs,
    reopenClosedTab,
    strip,
    splitOpen,
    splitAllowed,
    openToSide,
    collapseSplit,
} = useWorkspaceTabs();
// Mirrors the active file into the URL so a reload or shared link reopens it; the tree tells a folder's address apart.
useWorkspaceRoute(treeStore);

// Nothing to draw: the pane shows every way to get code in, and the home has no folder to show. Said only of a tree
// the sandbox actually sent: before one arrives (a sandbox still waking, or a first read that failed) emptiness is
// unknown, and "bring your code" over a workspace full of it is the wrong thing to say.
const emptyWorkspace = computed(() => hasSnapshot.value && tree.value.length === 0);
// The home (features/workspace/home): what is under the tabs. Showing it unsets the main pane's active tab and closes
// nothing, so the strip is a click away from where it was.
const { selected, pick, cover, homeDir } = useHome();
const homeCovered = computed(() => !emptyWorkspace.value && strip.value.main.active !== null);
const showHome = (): void => deselect(`main`);
// What a press puts in a pane fades up over what stood there, once it is read, so opening one never shows an empty pane. The
// tree's and the strip's own keys show each in the frame it is asked for.
const pressed =
    <Args extends readonly unknown[]>(show: (...args: Args) => void) =>
    (...args: Args): void =>
        void turnPressed(() => show(...args));
const press = {
    openFile: pressed(openFile),
    openAtLine: pressed(openAtLine),
    openDirectory: pressed(openDirectory),
    openDiff: pressed(openDiff),
    selectTab: pressed((id: string) => selectTab(id)),
    closeTab: pressed((id: string) => closeTab(id)),
    showHome: pressed(showHome),
};
// Collapse all is "back to the top": the tree folds shut and the home returns to the scope root's tiles, so the
// main view matches the tree it sits beside instead of staying in a folder the tree no longer shows open.
const atTop = computed(() => expanded.value.size === 0 && homeDir.value === workspaceDir.value && !homeCovered.value);
const collapseToTop = (): void => {
    collapseAll();
    pick(workspaceDir.value, `dir`);
    showHome();
};

// Below ~40rem the tree becomes a drawer over the viewer instead of a column. `drawerOpen` is separate from the
// persisted `sidebarCollapsed`, so a chat-narrowed session can't leave the explorer hidden on a later wide one.
const workspaceBody = ref<HTMLElement | undefined>(undefined);
const narrowBody = useNarrow(workspaceBody, 40);
const drawerOpen = ref(false);
// True while a split has stood the explorer aside, not the persisted `sidebarCollapsed`; clears when it closes.
const autoHidden = ref(false);
// Into its bar (SideColumn.vue), by the reader or by a split. Whichever of them brings it back, it stays for the rest of
// the split.
const explorerTucked = computed<boolean>({
    get: () => layout.sidebarCollapsed.value || autoHidden.value,
    set: (tucked) => {
        autoHidden.value = false;
        layout.setSidebarCollapsed(tucked);
    },
});
const explorerColumn = ref<InstanceType<typeof SideColumn>>();

const sidebarOpen = computed(() => (narrowBody.value ? drawerOpen.value : !explorerTucked.value));
const toggleSidebar = (): void => {
    if (narrowBody.value) {
        drawerOpen.value = !drawerOpen.value;
        return;
    }
    explorerColumn.value?.toggle();
};
// Opening a file is the drawer's whole purpose, so it closes the moment one lands.
watch(
    () => activeId.value,
    () => (drawerOpen.value = false),
);

// Nothing stands aside for a split where the explorer is a drawer, or one the reader already put away.
watch(splitOpen, (open) => (autoHidden.value = open && !narrowBody.value && !layout.sidebarCollapsed.value));

// Measured, not inferred from the window: the rail and chat panel have already taken their share of it.
const bodyWidth = ref(0);
let bodyObserver: ResizeObserver | undefined;
// Both panes need room for a diff (two gutters, ~80 characters each); see MIN_PANE_PX.
const canSplit = computed(() => toAppPx(bodyWidth.value) >= MIN_PANE_PX * 2);
const explorerRoom = computed(() => {
    if (narrowBody.value) {
        return 0;
    }
    return sidebarOpen.value ? indexWidth.value : STRIP_PX;
});
// The companion never squeezes its own pane below that floor; the explorer isn't the editor's to spend.
const maxSideWidth = computed(() =>
    Math.max(MIN_PANE_PX, toAppPx(bodyWidth.value) - MIN_PANE_PX - explorerRoom.value),
);
const sideWidth = computed(() => Math.min(layout.sidePaneWidth.value, maxSideWidth.value));
// The seam speaks in pointer coordinates; widths above are app pixels (see uiScale).
const seamWidth = computed<number>({
    get: () => toScreenPx(sideWidth.value),
    set: (px) => layout.setSidePaneWidth(toAppPx(px)),
});

// The store never asks the layout; this view says whether a split fits, folding the companion back if not.
watch(
    canSplit,
    (allowed) => {
        splitAllowed.value = allowed;
        // Only once measured: zero width isn't "too narrow", or a restored split collapses before the real width lands.
        if (!allowed && bodyWidth.value > 0) {
            collapseSplit();
        }
    },
    { immediate: true },
);

// Repos a directory-surface extension serves (Git, Docs, Apps, UI); selecting one opens its management tab,
// not an editor.
const { panels } = usePanels();
const { capabilities } = useCapabilities();
const manageableDirs = computed(
    () =>
        new Set(
            detectActivations(panels.value, capabilities.value).flatMap(({ extension, activation }) =>
                extension.surface === `directory` && activation.repo !== undefined ? [activation.repo] : [],
            ),
        ),
);
// Roles whose sessions start in each folder, computed once per render rather than re-filtered per row.
const { roles } = useRoles();
const roleDirs = computed(() => roleStartDirs(roles.value));
// Folder whose roles are open in the quick panel; undefined means closed.
const roleDir = ref<string | undefined>(undefined);

// Repositories carrying their own checks, keyed by repo id, which is also the tree path for every repo but the
// workspace root (which has no row of its own).
const { repos: declaringRepos } = useRepoChecks();
const checkDirs = computed(
    () => new Map((declaringRepos.value ?? []).map((entry) => [entry.repo, { adopted: entry.adopted, changed: entry.changed }])),
);
// Repository whose checks are open in the quick panel; undefined means closed.
const checksDir = ref<string | undefined>(undefined);
// Repositories with something to run, in the sandbox or on the owner's computers: what their .intentic/run.json
// declares, else the one run Start finds in their own files. Their ▷ opens the Run view on them (runView.ts).
const { repos: runningRepos } = useRunTargets();
const runDirs = computed(() => {
    const counts = new Map((runningRepos.value ?? []).map((entry) => [entry.repo, entry.targets.length]));
    // What Start finds is one more row wherever the file declares nothing for the sandbox (features/run/runRows.ts).
    for (const panel of panels.value) {
        if (panel.hasPanel && panel.sandboxTargets !== true) {
            counts.set(panel.repo, (counts.get(panel.repo) ?? 0) + 1);
        }
    }
    // A file that does not parse still opens the Run view, which says what is wrong with it.
    for (const entry of runningRepos.value ?? []) {
        counts.set(entry.repo, Math.max(counts.get(entry.repo) ?? 0, 1));
    }
    return counts;
});

// The workspace root's own count, for the toolbar's ▷: the root has no row to carry it.
const rootRuns = computed(() => runDirs.value.get(`root`) ?? 0);

// What each directory row offers beside its name (documents, roles, checks, management). Composed here, where the
// openers live; passed as a function so only on-screen rows are asked.
const rowActions = (dir: string): readonly RowAction[] =>
    rowActionsFor(dir, {
        plain: maker.value,
        manageableDirs: manageableDirs.value,
        roleDirs: roleDirs.value,
        checkDirs: checkDirs.value,
        openDirectory,
        openRoles: (target: string): void => {
            roleDir.value = target;
        },
        openChecks: (target: string): void => {
            checksDir.value = target;
        },
        runDirs: runDirs.value,
        openRuns: (repo: string): void => void router.push(runViewLink(repo)),
        openDocument,
    });

// The home's menu offers a folder the same rows; it is mounted by the pane, so they travel by injection.
provide(HOME_DIR_ACTIONS, rowActions);

// The file the reader is in; with two panes, the focused one's. Feeds presence and, through `pick`, the current entry.
const openPath = computed(() => (activeTab.value?.kind === `file` ? activeTab.value.path : undefined));
// A file opening from anywhere (tree, home, quick-open, chat) becomes the current entry: the home moves to its folder.
watch(
    openPath,
    (path) => {
        if (path !== undefined) {
            pick(path, `file`);
        }
    },
    { immediate: true },
);
// A row picked in the tree becomes the current entry. Under a cover (home/homeCover.ts) a folder picked there, by a click
// or by an arrow, is a page to read: the home comes forward over any open tab, which stays where it was.
const treeView = ref<InstanceType<typeof WorkspaceTree>>();
const pickRow = (entry: WorkspaceTreeEntry): void => {
    const type = opensAsFolder(entry) ? `dir` : entry.type;
    pick(entry.path, type);
    if (cover.value !== undefined && type === `dir`) {
        showHome();
    }
};
// Choosing a cover brings its page forward, whichever name replaces whichever. The first one also makes the tree its
// navigator: the explorer shows its folders (the tree, not a search's matches), and the tree takes the keyboard so the
// arrows turn the pages. A drawer is left shut, since it would cover the page it opened for.
watch(cover, async (name, was) => {
    if (name === undefined) {
        return;
    }
    showHome();
    if (was !== undefined) {
        return;
    }
    if (contentMode.value) {
        searchScope.value = `name`;
    }
    layout.setSidebarPanel(`files`);
    if (!narrowBody.value) {
        layout.setSidebarCollapsed(false);
        autoHidden.value = false;
    }
    await nextTick();
    await treeView.value?.focusTree();
});
// The home's search is the sidebar's: one query, each view answering it in its own scope (HomeView).
provide(HOME_SEARCH, { filter, scope: searchScope, contentMode, groups: searchGroups, searching, clear: clearFilter });
// Presence: announces the open file; component-scoped since it stops existing when this view unmounts.
watch(openPath, (path) => reportOpenPath(path), { immediate: true });
onBeforeUnmount(() => reportOpenPath(undefined));

const fileInput = ref<HTMLInputElement>();
// The whole body takes OS files a row or tile didn't: they land in the folder the explorer is rooted at, since with a
// project open the workspace root isn't on screen and files dropped there would vanish from the view that took them. A
// member who may not change that folder is offered no drop: the no-drop cursor, and no hint drawn.
const uploadsHere = computed(() => canWriteAt(workspaceDir.value));
const { rootDragging, onRootDragEnter, onRootDragOver, onRootDragLeave, onRootDrop } = useRootDrop({
    targetDir: () => workspaceDir.value,
    accepts: () => uploadsHere.value,
});

// The workspace's own rows in the search bar's funnel (ExplorerSearchBar.vue): the role lens filters the list to what
// a role's own reach would show, checked against the real tree rather than the card's text. A radio group (one at a
// time); "Nobody" is the off state.
const roleLensItems = computed<MenuItem[]>(() =>
    roles.value.length === 0
        ? []
        : [
              {
                  label: t(`workspace.workspaceDesktop.viewing`),
                  items: [
                      {
                          label: t(`workspace.workspaceDesktop.nobody`),
                          checked: lensRoleId.value === undefined,
                          command: () => (lensRoleId.value = undefined),
                      },
                      ...roles.value.map((role) => ({
                          label: role.label ?? role.id,
                          checked: lensRoleId.value === role.id,
                          command: () => (lensRoleId.value = role.id),
                      })),
                  ],
              },
          ],
);

// The lens's folder list rides a tooltip on the already-lit funnel, not a separate stripe (whose folder names
// wrapped to two lines).
const lensCard = computed(() => roles.value.find((role) => role.id === lensRoleId.value));
const lensTip = useLensTip(lensCard);

// This view's root, where a clipboard write targets the visible window, not the opener's (see clipboardOf).
const rootEl = ref<HTMLElement>();
const tabMenu = ref<{ show: (event: Event) => void }>();
const menuTabId = ref<string>();

// Every open tab across both panes: what "Close All" means.
const allTabs = computed(() => [...strip.value.main.tabs, ...strip.value.side.tabs]);

// Every close goes through the workspace's one guard (tabs/useCloseGuard.ts): a close that would discard unsaved
// edits, the editor's own or an extension editor's, waits for the reader's word, a lone × included. The store keeps the
// closed tabs for Reopen Closed Tab; the guard forgets their edits and dirty flags.
const { question: closeQuestion, asking: askingToClose, closeTab, closeTabs: requestClose, closeAnyway, keepOpen } = useCloseGuard();
// The strip-wide rows; Reopen survives an empty strip, since a mis-close leaves nothing else to right-click.
const stripActions = computed<TabStripActions>(() => ({
    closeAll: allTabs.value.length === 0 ? undefined : () => requestClose(new Set(allTabs.value.map((tab) => tab.id))),
    reopen: closedTabs.value.length === 0 ? undefined : () => reopenClosedTab(),
}));
const stripItems = computed<MenuItem[]>(() => tabStripMenu(`workspace`, stripActions.value));

// What the close verbs about one tab take with them: every other tab of its pane, or those after it.
const tabsBeside = (paneTabs: readonly { readonly id: string }[], id: string) => {
    const ids = paneTabs.map((tab) => tab.id);
    return { others: new Set(ids.filter((other) => other !== id)), toRight: new Set(ids.slice(ids.indexOf(id) + 1)) };
};

// The file-tab menu every strip shares (tabMenu.ts), with the Workspace's own way to the side: its other pane.
const tabMenuItems = computed<MenuItem[]>(() => {
    const id = menuTabId.value;
    if (id === undefined) {
        return stripItems.value;
    }
    // Acts on the tab that was right-clicked, in whichever pane holds it: a strip is a strip.
    const home = paneOf(strip.value, id) ?? `main`;
    const paneTabs = strip.value[home].tabs;
    const menuTab = paneTabs.find((tab) => tab.id === id);
    if (menuTab === undefined) {
        return [];
    }
    const { others, toRight } = tabsBeside(paneTabs, id);
    return fileTabMenu(`workspace`, {
        reopen: stripActions.value.reopen,
        closeAll: allTabs.value.length < 2 ? undefined : stripActions.value.closeAll,
        keep: id === strip.value[home].preview ? () => keepTab(id) : undefined,
        // The way into a split for pairings nothing can guess: a README beside its code, a test beside its subject. A move,
        // so a tab alone in the main pane has nothing to stand beside: the empty pane would fold it straight back.
        place: canSplit.value && (home === `side` || others.size > 0)
            ? {
                  label: home === `side` ? t(`workspace.workspaceDesktop.moveBack`) : t(`workspace.workspaceDesktop.openToSide`),
                  icon: `split-columns`,
                  command: `workspace.splitEditor`,
                  run: () => openToSide(id),
              }
            : undefined,
        close: () => closeTab(id),
        closeOthers: others.size === 0 ? undefined : () => requestClose(others),
        closeToRight: toRight.size === 0 ? undefined : () => requestClose(toRight),
        // Only file/diff tabs have a path to copy; clipboard write goes through this view's root (see clipboardOf).
        copyPath: menuTab.kind === `file` || menuTab.kind === `diff` ? { path: menuTab.path, root: () => rootEl.value } : undefined,
    });
});
// `id` is undefined for a right-click on empty strip space; an empty strip has no rows, so the browser's own
// menu is left alone.
const openTabMenu = (id: string | undefined, event: Event): void => {
    if (id === undefined && stripItems.value.length === 0) {
        return;
    }
    event.preventDefault();
    menuTabId.value = id;
    tabMenu.value?.show(event);
};

// Every workspace action as a registered command, palette-searchable and rebindable; hints show in the tab
// menu. Close/cycle chords are shared with the chat and terminal strips (tabSurface.ts resolves by focus).
//
// Chord picks dodge three owners of the keyboard:
// - browser: Ctrl+W/Shift+W/Tab and Ctrl+PageUp/Down are un-interceptable, so Close is Ctrl+Shift+X, Close
//   Others/Right are Ctrl+Shift+,/., Close All is Ctrl+Shift+Backspace, cycling is Alt+PageUp/Down.
// - Mod+F stays unbound (it's the browser's find-in-page, and Monaco's own find widget); search uses
//   Mod+Shift+F instead.
// - shell: a bound chord is forwarded off a focused terminal, so Mod+B (the tmux prefix) is avoided; the
//   explorer toggles on Ctrl+Shift+B instead.
// - rarely-used views (Show Files, Restore Points, Refresh, the two filters) ship unbound, palette-only.
const closeActiveTab = (): void => {
    if (activeId.value !== null) {
        closeTab(activeId.value);
    }
};
const closeOtherTabs = (): void => {
    if (activeId.value !== null) {
        requestClose(tabsBeside(tabs.value, activeId.value).others);
    }
};
const closeTabsToRight = (): void => {
    if (activeId.value !== null) {
        requestClose(tabsBeside(tabs.value, activeId.value).toRight);
    }
};
// The one close verb not about a single pane: "Close All" takes the companion pane's tabs too, ending the split.
const closeAllTabs = (): void => {
    if (allTabs.value.length > 0) {
        requestClose(new Set(allTabs.value.map((tab) => tab.id)));
    }
};
const searchBar = ref<InstanceType<typeof ExplorerSearchBar>>();
// Brings the Files list on screen: the column, or on a narrow page its drawer, over whatever file is open.
const revealFiles = (): void => {
    layout.setSidebarPanel(`files`);
    if (narrowBody.value) {
        drawerOpen.value = true;
        return;
    }
    layout.setSidebarCollapsed(false);
    autoHidden.value = false; // asked for the explorer by name: a split must not swallow the answer
};
// Written on the browser's bar, it is answered in the home's own tiles while they are on screen, and in the list else.
const explorerBar = useExplorerBar({
    search: explorerSearch,
    reveal: () => (homeCovered.value || cover.value !== undefined) && revealFiles(),
    enterTree: () => void treeView.value?.focusTree(),
});
// Reveals the Files sidebar with focus in the search input, selecting any previous query. Plain find keeps
// the last scope; Search in Files forces text scope.
const focusSearch = (scope?: "name" | "text"): void => {
    revealFiles();
    if (scope !== undefined) {
        searchScope.value = scope;
    }
    void nextTick(() => (explorerBar.carried ? explorerBar : searchBar.value)?.focus());
};
// Alt+PageDown/PageUp cycle the strip with wrap-around.
const cycleTab = (delta: number): void => {
    const count = tabs.value.length;
    if (count < 2) {
        return;
    }
    const index = tabs.value.findIndex((tab) => tab.id === activeId.value);
    const next = tabs.value[(index + delta + count) % count];
    if (next !== undefined) {
        selectTab(next.id);
    }
};
// What each command is called and bound to is declared once (builtinCommands.ts); the workspace gives it its handler.
const WORKSPACE_COMMANDS: readonly (readonly [BuiltinCommand, CommandRegistration[`handler`]])[] = [
    [`workspace.search`, () => focusSearch()],
    [`workspace.searchContent`, () => focusSearch(`text`)],
    [`workspace.showChanges`, openReview],
    [`workspace.showFiles`, () => focusSearch()],
    [`workspace.showHistory`, () => layout.setSidebarPanel(`history`)],
    [`workspace.showHome`, showHome],
    [`workspace.toggleSidebar`, () => toggleSidebar()],
    [`workspace.splitEditor`, () => openToSide()],
    [`workspace.unsplitEditor`, () => collapseSplit()],
    [`workspace.toggleIgnored`, () => layout.toggleShowIgnored()],
    [`workspace.toggleTests`, () => layout.toggleHideTests()],
    [`workspace.nextTab`, () => cycleTab(1)],
    [`workspace.previousTab`, () => cycleTab(-1)],
    [`workspace.closeTab`, closeActiveTab],
    [`workspace.closeOtherTabs`, closeOtherTabs],
    [`workspace.closeTabsToRight`, closeTabsToRight],
    [`workspace.closeAllTabs`, closeAllTabs],
    [`workspace.reopenClosedTab`, reopenClosedTab],
    [`workspace.refresh`, () => refetch()],
    [UNDO_DELETE, () => undoStep()],
];
let workspaceCommandDisposables: readonly Disposable[] = [];

onMounted(() => {
    // The pane's own width decides split geometry; the window's width already went partly to the rail and chat.
    bodyObserver = new ResizeObserver((entries) => {
        bodyWidth.value = entries[0]?.contentRect.width ?? 0;
    });
    if (workspaceBody.value !== undefined) {
        bodyObserver.observe(workspaceBody.value);
    }
    workspaceCommandDisposables = [
        publishContextKey(`workspaceFileUndoable`, fileUndoable),
        ...WORKSPACE_COMMANDS.map(([command, handler]) => registerBuiltin(command, handler)),
    ];
});
onBeforeUnmount(() => {
    bodyObserver?.disconnect();
    bodyObserver = undefined;
    for (const disposable of workspaceCommandDisposables) {
        disposable.dispose();
    }
    workspaceCommandDisposables = [];
});
const onPick = (event: Event): void => {
    const input = event.target as HTMLInputElement;
    if (input.files !== null && input.files.length > 0 && uploadsHere.value) {
        void enqueue(workspaceDir.value, filesToEntries(input.files));
    }
    input.value = ``;
};

// Tooltips teach their command's key via commandShortcut, so a remap re-renders the key cap.
const explorerTooltip = computed((): Tip => ({
    title: sidebarOpen.value ? t(`workspace.workspaceDesktop.hideExplorer`) : t(`workspace.workspaceDesktop.showExplorer`),
    keys: commandShortcut(`workspace.toggleSidebar`),
}));
const homeTooltip = computed((): Tip => ({
    title: t(`workspace.workspaceDesktop.showHome`),
    keys: commandShortcut(`workspace.showHome`),
    note: t(`workspace.workspaceDesktop.tabsStayOpen`),
}));
// The include field's grammar as three samples and what each matches, rather than a sentence about commas.
</script>

<template>
    <!-- Swallows drops that miss the explorer, so the browser doesn't navigate to the file (wiping unsaved buffers). -->
    <!-- THE WORKSPACE ARRIVES: the page rises the few pixels of `ui-enter` while the explorer slides in from the left edge
         it lives at, so opening the workspace reads as the file tree and the editor taking their places (motion.css). -->
    <div
        ref="rootEl"
        class="ws ui-enter flex h-full min-h-0 flex-col overflow-hidden bg-canvas text-content"
        :class="{ 'ws-scoped': !isShared(workspaceView) }"
        @dragover.prevent
        @drop.prevent
    >
        <!-- Sidebar + viewer, only the leaf panes scroll. The whole body is the root drop target; a row captures its own. -->
        <div
            ref="workspaceBody"
            class="relative flex min-h-0 flex-1"
            @pointerover.once="warmMonaco"
            @focusin.once="warmMonaco"
            @dragenter="onRootDragEnter"
            @dragover="onRootDragOver"
            @dragleave="onRootDragLeave"
            @drop="onRootDrop"
        >
            <!-- A column when there's room for two, dragged by its edge and down to a bar; a drawer over the viewer otherwise,
                 which ignores the stored column width. -->
            <!-- Slides in from the left edge it opens at, as a column or as the narrow pane's drawer (motion.css). -->
            <SideColumn
                v-if="!narrowBody || drawerOpen"
                ref="explorerColumn"
                v-model:width="indexWidth"
                v-model:tucked="explorerTucked"
                class="ui-enter ui-enter-from-start"
                :class="narrowBody ? `absolute inset-y-0 left-0 z-20 w-[min(20rem,85%)] shadow-xl` : ``"
                column-class="min-h-0 pl-1"
                :title="words.workspace"
                :min="MIN_INDEX_WIDTH"
                :max="MAX_INDEX_WIDTH"
                :reset="INDEX_WIDTH"
                :drawn-as="INDEX_WIDTH_CSS"
                :keep="MIN_PANE_PX"
                :resizable="!narrowBody"
                :keys="commandShortcut(`workspace.toggleSidebar`)"
                :note="autoHidden ? t(`workspace.workspaceDesktop.hiddenForSplit`) : undefined"
            >
                <!-- THE COLUMN'S HEAD, as every index names itself (SplitView's docked rail, 2026-12-03): the view's name at a
                     column heading's size, a page's padding below the top, so "Workspace" stands where "Settings" and "Messages"
                     do and the head no longer jumps up and shrinks between rail views. It sat in the window's top bar as a
                     13px Files | Changes switch until 2026-12-04, the last column naming itself there. Its controls, in
                     the corner every view keeps them in: files in, what arrived, and re-reading whatever the open part
                     shows, which never moves. Text on the 16px column (the column's `pl-1` and this 12px), with the tabs and the panels' loose lines. -->
                <header class="mt-(--ui-page-padding) flex min-h-8 shrink-0 items-center gap-2 pl-3 pr-2">
                    <h1 class="min-w-0 flex-1 truncate text-lg leading-tight font-semibold tracking-tight">{{ words.workspace }}</h1>
                    <button
                        v-if="uploadsHere"
                        type="button"
                        :class="ui.iconButton({ size: `md` })"
                        v-tooltip.bottom="t(`workspace.workspaceDesktop.upload`)"
                        :aria-label="t(`workspace.workspaceDesktop.upload`)"
                        data-upload
                        @click="fileInput?.click()"
                    >
                        <Icon name="upload" class="text-sm" />
                    </button>
                    <DownloadsButton cross="start" />
                    <button
                        type="button"
                        :class="ui.iconButton({ size: `md` })"
                        :disabled="partRefresh.disabled"
                        v-tooltip.bottom="partRefresh.tip"
                        :aria-label="partRefresh.label"
                        @click="partRefresh.run()"
                    >
                        <Icon name="refresh" class="text-sm" :spin="partRefresh.spinning" />
                    </button>
                </header>
                <!-- The column's PARTS, underlined, since each holds a different thing (segmented.ts): Files, Changes and
                     Restore points, the last a part of its own rather than a toggle icon that lit neither tab. Full bleed
                     (`-ml-1` over the column's `pl-1`), so its hairline runs edge to edge as the top of the part below. -->
                <SegmentedControl
                    v-model="sidebarMode"
                    variant="underline"
                    size="xs"
                    :options="sidebarModeOptions"
                    :aria-label="words.workspace"
                    class="-ml-1 mt-3 shrink-0 pl-4 pr-2"
                />
                <Stage :at="sidebarMode" class="min-h-0 flex-1" view="flex h-full min-h-0 flex-col">
                    <ReviewPanel v-if="layout.sidebarPanel.value === 'changes'" :key="scopeKey(workspaceView)" @open-diff="press.openDiff" />
                    <HistoryPanel v-else-if="layout.sidebarPanel.value === 'history'" ref="historyPanel" @open-diff="press.openDiff" />
                    <!-- The search box over the Files list, the same one a folder of this computer shows (ExplorerSearchBar.vue). -->
                    <ExplorerSearchBar
                        v-if="layout.sidebarPanel.value === 'files'"
                        ref="searchBar"
                        class="pt-2"
                        :carried="explorerBar.carried"
                        :search="explorerSearch"
                        :tree-filters="roleLensItems"
                        :tree-filtered="lensRoleId !== undefined"
                        :filter-tip="lensTip"
                    >
                        <template #tools>
                            <!-- Running the root's own project: root is a repo with no tree row, so its ▷ lives here, shown once its
                                 .intentic/run.json or its own files (a Procfile, a dev script) give it something to run. -->
                            <RouterLink
                                v-if="rootRuns > 0"
                                :to="runViewLink('root')"
                                :class="ui.textButton({ tone: `quiet`, inline: true }, `flex shrink-0 items-center rounded-md px-1.5 py-0.5`)"
                                v-tooltip.bottom="t(`workspace.workspaceDesktop.runWorkspace`)"
                                :aria-label="t(`workspace.workspaceDesktop.runWorkspace`)"
                            >
                                <Icon name="play" class="text-xs" />
                            </RouterLink>
                            <!-- Collapse every open folder and take the home back to the root's tiles; inert while a filter forces
                                 matches open, or when already there. -->
                            <button
                                v-if="!contentMode"
                                type="button"
                                :class="ui.iconButton({ size: `xs` }, `shrink-0 hover:bg-transparent`)"
                                :disabled="filter.trim() !== '' || atTop"
                                v-tooltip.bottom="t(`workspace.workspaceDesktop.collapseAll`)"
                                :aria-label="t(`workspace.workspaceDesktop.collapseAllFolders`)"
                                @click="collapseToTop"
                            >
                                <Icon name="collapse-all" class="text-xs" />
                            </button>
                        </template>
                    </ExplorerSearchBar>
                    <!-- Both lists window against a scroller of their own, so neither grows a row per file in the workspace. -->
                    <div v-if="layout.sidebarPanel.value === 'files' && contentMode" class="min-h-0 flex-1">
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
                            @open-match="press.openAtLine"
                            @load-more="searchLoadMore"
                        />
                    </div>
                    <!-- Padding belongs to the tree, not this wrapper: it owns the scrollport, and the window measures against it. -->
                    <div v-else-if="layout.sidebarPanel.value === 'files'" class="min-h-0 flex-1">
                        <WorkspaceTree
                            ref="treeView"
                            :tree="scopedTree"
                            :root-dir="workspaceDir"
                            :root-hidden="scopedRootHidden"
                            :barren="scopedBarren"
                            :filter="filter"
                            :loading="isLoading"
                            :selected-path="selected"
                            :manageable-dirs="manageableDirs"
                            :row-actions="rowActions"
                            :project-focus="projectFocus"
                            @open-file="press.openFile"
                            @open-directory="press.openDirectory"
                            :cover="cover"
                            @pick="pickRow"
                            @clear="selected = undefined"
                            @cover="(name) => (cover = name)"
                        />
                    </div>
                    <!-- The open project, said quietly at the explorer's foot rather than above the rows, where it read as a
                         prompt to lift the scope (WorkspaceScopeNote.vue). -->
                    <WorkspaceScopeNote v-if="layout.sidebarPanel.value === 'files'" />
                </Stage>
                <!-- Root drop hint over the whole panel; files mode only, since review/history aren't drop targets. -->
                <!-- A folder row shows its own inset ring instead of this one. -->
                <DropZone v-if="rootDragging && layout.sidebarPanel.value === 'files'" />
            </SideColumn>

            <!-- Dismisses the drawer by clicking the file it covers, the only affordance the toggle doesn't already provide. -->
            <div v-if="narrowBody && sidebarOpen" class="ui-enter-fade absolute inset-0 z-10 bg-black/30" @click="drawerOpen = false"></div>

            <!-- The editor: one pane, or two with a seam (EditorStrip). Workspace chrome rides the main pane's bar as slots. -->
            <div class="relative flex min-h-0 min-w-0 flex-1">
                <EditorPane
                    pane="main"
                    :broken="scopeBroken"
                    :empty="emptyWorkspace"
                    @select="press.selectTab"
                    @keep="keepTab"
                    @close="press.closeTab"
                    @contextmenu="openTabMenu"
                    @pick="fileInput?.click()"
                >
                    <template #lead>
                        <!-- Tucked away, the explorer's own bar stands here and is the way back to it. -->
                        <button
                            v-if="narrowBody || sidebarOpen"
                            type="button"
                            :class="ui.iconButton({ size: `md` }, `mx-1 self-center`)"
                            @click="toggleSidebar"
                            v-tooltip.bottom="explorerTooltip"
                            :aria-label="t(`workspace.workspaceDesktop.toggleExplorer`)"
                        >
                            <Icon name="bars" class="text-sm" />
                        </button>
                        <!-- What is under the tabs, without closing any; only while a tab covers the home. -->
                        <button
                            v-if="homeCovered"
                            type="button"
                            :class="ui.iconButton({ size: `md` }, `mr-1 self-center`)"
                            @click="press.showHome"
                            v-tooltip.bottom="homeTooltip"
                            :aria-label="t(`workspace.workspaceDesktop.showHome`)"
                        >
                            <Icon name="th-large" class="text-sm" />
                        </button>
                    </template>
                    <template #status>
                        <div class="flex shrink-0 items-center gap-2 px-2">
                            <span
                                v-if="actionError"
                                class="max-w-64 truncate text-2xs text-danger"
                                v-tooltip.bottom="actionError.detail ?? actionError.title"
                                >{{ actionError.title }}</span
                            >
                            <!-- The one remaining status: a single spinner for both a running file action and a tree (re)load. -->
                            <Icon
                                name="spinner"
                                v-if="busy || isLoading"
                                class="text-sm text-muted"
                                spin
                                :aria-label="t(`workspace.words.working`)"
                            />
                            <!-- Suppressed while the scope itself is broken, since the pane below already says so at full size. -->
                            <span v-if="error && !scopeBroken" class="max-w-64 truncate text-2xs text-danger" v-tooltip.bottom.overflow="error">{{
                                error
                            }}</span>
                            <!-- Which copy of the workspace this is (its main line on the shared tree), and a new agent from it. -->
                            <WorkspaceScopeChip />
                            <!-- Which folder the tree is rooted at; absent on the whole tree. -->
                            <WorkspaceDirChip />
                            <input ref="fileInput" type="file" multiple class="hidden" @change="onPick" />
                        </div>
                    </template>
                </EditorPane>
                <!-- The seam sizes the companion pane, dragged left to grow the diff; double-click resets its opening width. -->
                <ResizeSeam
                    v-if="splitOpen && !scopeBroken"
                    v-model="seamWidth"
                    pane="after"
                    :min="toScreenPx(MIN_PANE_PX)"
                    :max="toScreenPx(maxSideWidth)"
                    :reset="toScreenPx(DEFAULT_SIDE_PANE_WIDTH)"
                />
                <div
                    v-if="splitOpen && !scopeBroken"
                    class="flex min-h-0 shrink-0 flex-col border-l border-line"
                    :style="{ width: uiLength(sideWidth) }"
                >
                    <EditorPane pane="side" @select="press.selectTab" @keep="keepTab" @close="press.closeTab" @contextmenu="openTabMenu" />
                </div>
                <!-- Drop-to-root hint for OS files; a row or tile on the move lights the folder it is over instead. -->
                <DropZone v-if="rootDragging" :label="t(`workspace.workspaceDesktop.dropFilesToAdd`)" />
            </div>
        </div>

        <!-- Right-click tab menu, plus the confirm shown before a bulk close discards unsaved edits. -->
        <ContextMenu ref="tabMenu" :model="tabMenuItems" :min-width="13" />
        <CloseGuardDialog :open="askingToClose" :question="closeQuestion" @cancel="keepOpen" @confirm="closeAnyway" />
        <BringProjectModal @pick="fileInput?.click()" />
        <!-- Opened by a directory row's person icon: who works there, and how to add one. Mounted here, not the tree. -->
        <DirectoryRoles v-model="roleDir" />
        <DirectoryChecks v-model="checksDir" />
        <!-- The pill a row or tile becomes while the pointer carries it, over either surface. -->
        <EntryDragGhost />
        <MoveConflictDialog />
    </div>
</template>
