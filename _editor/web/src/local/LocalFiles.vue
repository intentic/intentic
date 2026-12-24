<script setup lang="ts">
import { Button, Icon, type Tip, ui, ContextMenu } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, nextTick, onMounted, onUnmounted, provide, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { askLocalApp, LOCAL_OPEN_EVENT, localFace } from "../app/environments/local";
import { localHost } from "../app/environments/localHost";
import { useExtensionHost } from "../extension-host/useExtensionHost";
import WorkspaceTree from "../features/workspace/explorer/WorkspaceTree.vue";
import { useWorkspaceTree } from "../models/workspace/tree/useWorkspaceTree";
import { useRootDrop } from "../features/workspace/explorer/transfer/useRootDrop";
import EditorPane from "../features/workspace/files/EditorPane.vue";
import { supportsRoute } from "../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../client/sandbox/useSandbox";
import { HOISTED_CONTEXT } from "../features/workspace/files/viewerChrome";
import ExplorerSearchBar from "../features/workspace/search/ExplorerSearchBar.vue";
import WorkspaceSearchResults from "../features/workspace/search/WorkspaceSearchResults.vue";
import { useExplorerSearch } from "../features/workspace/search/useExplorerSearch";
import CloseGuardDialog from "../features/workspace/tabs/CloseGuardDialog.vue";
import MoveConflictDialog from "../features/workspace/explorer/transfer/MoveConflictDialog.vue";
import { useCloseGuard } from "../features/workspace/tabs/useCloseGuard";
import { useWorkspaceTabs } from "../models/workspace/tabs/useWorkspaceTabs";
import type { Disposable } from "@intentic/extension-api";
import QuickOpen from "../shell/commands/QuickOpen.vue";
import ShortcutSheet from "../shell/commands/ShortcutSheet.vue";
import { useQuickOpen } from "../workbench/commands/useQuickOpen";
import { openedPath } from "./appEvents";
import { useFolderSandbox, useOtherAccount, useSandboxOpening } from "./folderSandbox";
import { folderDrawn } from "./folderSwitch";
import LocalBringBack from "./bring-back/LocalBringBack.vue";
import { useQuietChecks } from "./bring-back/useBringBack";
import LocalEmptyFolder from "./LocalEmptyFolder.vue";
import LocalFolderMenu from "./LocalFolderMenu.vue";
import { registerBuiltin } from "../workbench/commands/builtinCommands";
import { folderButtonOf } from "./setup/setupView";
import { nameOf } from "./places";
import { useLocalProject } from "./useLocalProject";
import { useAgentChoice } from "./agents/agentChoice";

// A desktop window on a folder of the user's own disk: the workspace's own explorer and editor pane, reading through the
// app's sidecar (app/environments/local.ts), and nothing that needs a sandbox. A document opened on its own shows alone
// until its folder is asked for; a folder shows its tree beside whatever is open.

const t = useT();
const face = localFace();

// The viewers (images, PDF, Office, EPUB) are extensions; this is the host that activates them for this window.
useExtensionHost();

const { listingOf, hiddenIn, keepListed, hasSnapshot, error, isLoading, busy, expanded, collapseAll } = useWorkspaceTree();
const tree = computed(() => listingOf(``) ?? []);
keepListed(() => ``);
const rootHidden = computed(() => hiddenIn(``));
// The folder's files are drawn, or its listing has said why they cannot be: a switch to this folder may show it now
// rather than hold the one it left (folderSwitch.ts).
const { activeSandboxId } = useSandbox();
watch(
    () => (hasSnapshot.value || error.value !== undefined ? activeSandboxId.value : undefined),
    (drawnFor) => {
        if (drawnFor !== undefined) {
            folderDrawn(drawnFor);
        }
    },
    { immediate: true },
);
// A folder whose listing has not come back yet: the window's connection to the app's sidecar still opening, or the walk
// still under way. Said as such, never as an empty folder: until the listing is in, nothing is known about what is there.
const folderLoading = computed(() => face?.file === undefined && !hasSnapshot.value && error.value === undefined);
// A folder whose listing has come back with nothing to draw. A document opened on its own is never one: its folder is
// not what the window shows.
const folderEmpty = computed(() => face?.file === undefined && hasSnapshot.value && listingOf(``)?.length === 0 && error.value === undefined);
// A wait long enough to need its reason: a big folder, or one in a WSL distro, is read for seconds the first time.
const SLOW_LOAD_MS = 4000;
const loadingSlow = ref(false);
let slowTimer: ReturnType<typeof setTimeout> | undefined;
watch(
    folderLoading,
    (loading) => {
        clearTimeout(slowTimer);
        loadingSlow.value = false;
        if (loading) {
            slowTimer = setTimeout(() => (loadingSlow.value = true), SLOW_LOAD_MS);
        }
    },
    { immediate: true },
);
onUnmounted(() => clearTimeout(slowTimer));

const { activeId, activeTab, openFile, openAtLine, openDirectory, selectTab, keepTab } = useWorkspaceTabs();
// Every close of a tab that would lose unsaved edits asks first (useCloseGuard.ts): the pane shows a closed tab's edits
// nowhere else, so a tab holding some closes only once the reader agrees. The window's own close asks from the shell
// (LocalShell.vue, unsaved/useUnsavedGuard.ts), which stands whichever screen the window is on.
const { dirty, unsavedPaths, ask: askToClose, question, asking, closeTab, closeAnyway, keepOpen } = useCloseGuard();
// Another folder in this window's place (LocalFolderMenu.vue) takes the unsaved edits with the folder it leaves, so it is
// asked about as a close is.
const leaving = (go: () => void): void => {
    if (!dirty.value) {
        go();
        return;
    }
    askToClose({ what: `folder`, paths: unsavedPaths(), close: go });
};

// The outline the tree shows while the folder is read: rows of differing length, so it reads as a listing on its way.
const TREE_OUTLINE = [`w-24`, `w-32`, `w-20`, `w-40`, `w-28`, `w-36`, `w-16`] as const;

// The breadcrumb and the viewer's actions ride the tab row, as they do in the workspace.
provide(HOISTED_CONTEXT, true);

const selected = ref<string | undefined>(undefined);
const treeShown = ref(face?.file === undefined);
// What the file manager will show, named: the entry picked in the tree, or the folder itself (the app's local.rs `reveal`).
const revealTip = computed((): Tip => ({
    title: t(`local.localFiles.reveal`),
    note: selected.value === undefined ? (face?.name ?? ``) : nameOf(selected.value),
}));

// Files from the computer's own file manager, dropped anywhere a folder row or the folder's home didn't take them, land
// in the folder itself, copied by the sidecar as the workspace's drop uploads to /work. Without this an empty folder,
// the one the app opens on first, had nowhere to drop at all. A document's own window writes only that document, and a
// read-only one nothing, so neither takes a drop.
const { rootDragging, onRootDragEnter, onRootDragOver, onRootDragLeave, onRootDrop } = useRootDrop({
    targetDir: () => ``,
    accepts: () => face !== undefined && face.file === undefined && supportsRoute(`POST /workspace/upload`),
});

// THE WAY FROM THIS FOLDER TO AN AGENT: its sandbox, opened once it has one; otherwise asked for on the folder's own
// page for it (setup/LocalSandboxSetup.vue) and made for it while the reader keeps working, the button saying how far it
// is (setupView.ts `folderButtonOf`).
const hasSandbox = useFolderSandbox();
const otherAccount = useOtherAccount();
const { setup, signingIn, ask: askForSandbox } = useLocalProject();
const sandboxButton = computed(() =>
    folderButtonOf({ hasSandbox: hasSandbox.value, setup: setup.value, signingIn: signingIn.value, otherAccount: otherAccount.value }),
);
// What agents changed there, looked for once the folder is in its sandbox (its first copy done), so Bring back appears
// when there is something to bring back.
useQuietChecks(() => face !== undefined && face.file === undefined && hasSandbox.value && (setup.value === undefined || setup.value.state === `ready`));
// The press that opens the sandbox, seen at once: the app looks whether the sandbox is stopped before the workspace goes
// up, and the button says so from the press on, spinning and locked, until the app says it is up (folderSandbox.ts).
const { stage: opening, begin: beginOpening } = useSandboxOpening();
const openingShown = computed(() => opening.value !== undefined && sandboxButton.value.press === `open`);
const sandboxLabel = computed(() => {
    if (openingShown.value) {
        return opening.value === `starting` ? t(`local.localFiles.startingSandbox`) : t(`local.localFiles.openingSandbox`);
    }
    return sandboxButton.value.label;
});
// What a folder's sandbox IS, which is what the two presses that make or open one are worth explaining. A button under
// way says how far in its own label, and one carrying the sandbox's next step has the card above it saying why: neither
// wants a note about keeping a folder in sync.
const sandboxTip = computed<Tip | undefined>(() => {
    if (openingShown.value) {
        return opening.value === `starting` ? { title: t(`local.localFiles.startingSandbox`), note: t(`local.localFiles.startingHint`) } : undefined;
    }
    switch (sandboxButton.value.press) {
        case `open`:
            return { title: t(`local.localFiles.syncedSandbox`), note: t(`local.localFiles.startsIfStopped`) };
        case `ask`:
            return { title: t(`local.localFiles.ownSandbox`), note: t(`local.localFiles.keepsFolderSynced`) };
        case `switch`: {
            const owner = otherAccount.value?.owner;
            return {
                title: owner === undefined ? t(`local.localFiles.otherAccountUnknownTitle`) : t(`local.localFiles.otherAccountTitle`, { owner }),
                note: t(`local.localFiles.otherAccountNote`),
            };
        }
        default:
            return undefined;
    }
});
// Another account's sandbox: a sign-in that asks which account, in the browser.
const switchAccount = async (): Promise<void> => {
    try {
        await localHost().signIn({ switchAccount: true });
    } catch (failure) {
        console.warn(`[local] the sign-in could not be started`, failure);
    }
};
const router = useRouter();
// Where this computer runs agents itself, the press that asks for one offers both places (agents/agentChoice.ts).
const { menu: choiceMenu, items: choiceItems, offer: offerAgent } = useAgentChoice();
const toSandbox = (event?: Event): void => {
    const press = sandboxButton.value.press;
    switch (press) {
        // The folder's sandbox, started first if it is stopped (the app's project.rs `open_existing`), the button saying
        // it is on its way until the app says it is up.
        case `open`:
            // Once is enough: a second press while it opens would only ask the app to look and open it again.
            if (opening.value === undefined) {
                beginOpening();
                askLocalApp(`sandbox`);
            }
            return;
        // Asked for, or on its way: the folder's page for it, which says how far it is and holds whatever there is to do.
        case `ask`:
            offerAgent(event, { draft: ``, sandbox: () => askForSandbox((path) => void router.push(path)) });
            return;
        case `view`:
            askForSandbox((path) => void router.push(path));
            return;
        // Another account's sandbox: a sign-in that asks which account, in the browser; the button follows the switch
        // when the app says whose the folder's sandbox is now (folderSandbox.ts).
        case `switch`:
            void switchAccount();
    }
};

// The way from a file to an agent: a conversation about it, which the app starts (the tree's menu offers the same).
const activePath = computed(() => (activeTab.value?.kind === `file` ? activeTab.value.path : undefined));
// Asked from the tree's menu, the choice opens where that menu was: the menu's own press is gone by then.
const menuPoint = ref<{ readonly x: number; readonly y: number }>();
const ask = (path: string, event?: Event): void => {
    const at = menuPoint.value;
    const where = event ?? (at === undefined ? undefined : new MouseEvent(`click`, { clientX: at.x, clientY: at.y }));
    offerAgent(where, { draft: t(`local.agents.choice.aboutFile`, { path }), sandbox: () => askLocalApp(`ask`, { path }) });
};
const askActive = (event: Event): void => {
    if (activePath.value !== undefined) {
        ask(activePath.value, event);
    }
};

// --- Finding things: a file by name (the palette), the folder's files and text (the search above the tree) ------------
const { isOpen: paletteOpen } = useQuickOpen();
const openKept = (path: string): void => openFile(path, `keep`);

// The workspace explorer's own search (ExplorerSearchBar.vue): Name filters the tree, Text searches the folder's files
// and shows its matches in the tree's place. The same box, the same switches and the same answer as in a sandbox.
const explorerSearch = useExplorerSearch();
const { filter, scope, contentMode, results, clear: clearSearch } = explorerSearch;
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
const searchBar = ref<InstanceType<typeof ExplorerSearchBar>>();
// Into the search box, the folder's text asked for by name (Ctrl/Cmd+Shift+F) switching it to Text.
const focusSearch = async (asked?: `text`): Promise<void> => {
    treeShown.value = true;
    if (asked !== undefined) {
        scope.value = asked;
    }
    await nextTick();
    searchBar.value?.focus();
};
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

// The workspace's own commands for what this page does, bound through the one registry and dispatcher (LocalShell.vue
// mounts it), so the person's keymap, Settings › Keyboard and the chords are the workspace's. Closing a tab is Mod+W
// here, a key the desktop app's window may take and a browser tab may not, where the workspace's default is Ctrl+Shift+X.
let commands: readonly Disposable[] = [];
const bindCommands = (): readonly Disposable[] => [
    registerBuiltin(`workspace.goToAnything`, () => {
        paletteOpen.value = true;
    }),
    registerBuiltin(`workspace.searchContent`, () => void focusSearch(`text`)),
    // Exactly what the active tab's × does, the question about its unsaved edits included.
    registerBuiltin(
        `workspace.closeTab`,
        () => {
            if (activeId.value !== null) {
                closeTab(activeId.value);
            }
        },
        { keybinding: `Mod+W` },
    ),
];

// A file of this folder opened from outside the window (a double-click in the file manager): here, kept, and found in
// the tree.
const onOpened = (event: Event): void => {
    const path = openedPath(event);
    if (path !== undefined) {
        openFile(path, `keep`);
        selected.value = path;
    }
};

onMounted(() => {
    if (face?.file !== undefined) {
        openFile(face.file, `keep`);
    }
    commands = bindCommands();
    window.addEventListener(LOCAL_OPEN_EVENT, onOpened);
});
onUnmounted(() => {
    for (const command of commands) {
        command.dispose();
    }
    commands = [];
    window.removeEventListener(LOCAL_OPEN_EVENT, onOpened);
});
</script>

<template>
    <!-- The shell's page: the folder's explorer beside its documents, filling what the rail leaves (LocalShell.vue). The
         whole page is the folder's drop target; a folder row or the home's tiles take their own drops first. -->
    <div
        class="flex h-full w-full overflow-hidden"
        @contextmenu.capture="menuPoint = { x: $event.clientX, y: $event.clientY }"
        @dragenter="onRootDragEnter"
        @dragover="onRootDragOver"
        @dragleave="onRootDragLeave"
        @drop="onRootDrop"
    >
        <!-- Busy while the folder's listing is out: the outline below says so to the eye, this to a screen reader. -->
        <aside v-if="treeShown" class="ui-side-pane relative flex w-72 shrink-0 flex-col border-r border-line bg-card pl-1" :aria-busy="folderLoading">
            <div class="flex h-9 shrink-0 items-center gap-1 border-b border-line pl-1.5 pr-1">
                <!-- The folder's name, and every other folder and document of this computer behind it (LocalFolderMenu.vue). -->
                <LocalFolderMenu :leaving="leaving" />
                <span class="flex-1"></span>
                <Icon v-if="busy || isLoading || folderLoading" name="spinner" class="text-sm text-muted" spin :aria-label="t(`workspace.words.working`)" />
                <!-- The entry picked in the tree, selected in the file manager; with none picked, the folder itself, opened. -->
                <button
                    type="button"
                    :class="ui.iconButton({ size: `md` })"
                    v-tooltip.bottom="revealTip"
                    :aria-label="`${revealTip.title}: ${revealTip.note}`"
                    @click="askLocalApp(`reveal`, { path: selected })"
                >
                    <Icon name="external-link" class="text-sm" />
                </button>
            </div>
            <!-- The workspace's search box (Ctrl/Cmd+Shift+F for Text): matches take the tree's place, and Esc brings it back. -->
            <ExplorerSearchBar ref="searchBar" :search="explorerSearch" @submit="openFirstMatch">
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
            <div v-else-if="folderLoading" class="min-h-0 flex-1 overflow-hidden px-2 py-1.5" aria-hidden="true">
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
                    @ask="(path) => ask(path)"
                />
            </div>
            <!-- What agents changed in the folder's own sandbox, brought back on request (bring-back/LocalBringBack.vue). -->
            <LocalBringBack v-if="face !== undefined && face.file === undefined && hasSandbox" />
            <!-- The way from this folder to an agent: its own sandbox, its copy kept in sync with it (the app's project.rs). Not for
                 a folder with nothing in it yet, which would hand an agent nothing to work on. -->
            <div v-if="face !== undefined && face.file === undefined && !folderEmpty && !folderLoading" class="shrink-0 border-t border-line p-2">
                <Button
                    class="w-full"
                    size="small"
                    tier="boring"
                    :label="sandboxLabel"
                    :loading="openingShown"
                    v-tooltip.top="sandboxTip"
                    @click="toSandbox"
                />
            </div>
            <!-- The folder taking a drop, drawn over its tree as the workspace draws it; a folder row lights its own ring. -->
            <div
                v-if="rootDragging"
                class="pointer-events-none absolute inset-1 z-10 rounded-sm border-2 border-dashed border-primary-500/60 bg-primary-500/6"
            ></div>
        </aside>
        <div class="relative flex min-h-0 min-w-0 flex-1">
            <EditorPane pane="main" :empty="folderEmpty || folderLoading" @select="selectTab" @keep="keepTab" @close="closeTab">
                <!-- A folder with nothing in it yet (the one the app starts in, first of all): what it is for, and the ways to fill it.
                     Before its listing is in, the folder being opened, by name. -->
                <template #empty>
                    <div v-if="folderLoading" class="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center" role="status">
                        <Icon name="spinner" spin class="text-lg text-muted" />
                        <p class="text-sm text-content">{{ t(`local.localFiles.opening`, { name: face?.name ?? `` }) }}</p>
                        <p v-if="loadingSlow" class="max-w-read-sm text-xs text-subtle">{{ t(`local.localFiles.openingSlow`) }}</p>
                    </div>
                    <LocalEmptyFolder v-else />
                </template>
                <template #lead>
                    <button
                        type="button"
                        :class="ui.iconButton({ size: `md` }, `mx-1 self-center`)"
                        v-tooltip.bottom="t(`local.localFiles.toggleFolder`)"
                        :aria-label="t(`local.localFiles.toggleFolder`)"
                        @click="treeShown = !treeShown"
                    >
                        <Icon name="bars" class="text-sm" />
                    </button>
                </template>
                <template #status>
                    <Button
                        v-if="activePath !== undefined"
                        class="mx-1.5 shrink-0 self-center"
                        size="small"
                        tier="boring"
                        :label="t(`local.localFiles.askAgent`)"
                        v-tooltip.bottom="{ title: t(`local.localFiles.askAgent`), note: t(`local.localFiles.askAgentHint`) }"
                        @click="askActive"
                    >
                        <template #icon><Icon name="robot" /></template>
                    </Button>
                </template>
            </EditorPane>
            <!-- Where a drop lands, said over the documents while files are over the window. Opaque, since what it covers is
                 centred too (the empty folder's own words) and would read through it. -->
            <div
                v-if="rootDragging"
                class="pointer-events-none absolute inset-2 z-10 flex flex-col items-center justify-center gap-2 rounded-sm border-2 border-dashed border-primary-500/60 bg-canvas/95 text-accent"
            >
                <Icon name="upload" class="text-2xl" />
                <span class="text-xs font-medium">{{ t(`local.localFiles.dropFilesToAdd`, { name: face?.name ?? `` }) }}</span>
            </div>
        </div>
        <!-- Ctrl/Cmd+P: this folder's files alone, each opened here. -->
        <QuickOpen :open-file="openKept" />
        <ShortcutSheet />
        <!-- A close that would discard unsaved edits, the window's (held back by the app) or a tab's: it happens only on the reader's word. -->
        <CloseGuardDialog :open="asking" :question="question" @cancel="keepOpen" @confirm="closeAnyway" />
        <MoveConflictDialog />
        <!-- Where the agent asked for runs: on this computer, or in a sandbox (agents/agentChoice.ts). -->
        <ContextMenu ref="choiceMenu" :model="choiceItems" :min-width="14" />
    </div>
</template>
