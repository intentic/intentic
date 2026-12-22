<script setup lang="ts">
import type { ViewBadge,Disposable } from "@intentic/extension-api";
import { localPath } from "@intentic/sandbox-contract/app-routes";
import { useT } from "@intentic/ui/i18n";
import { loadChunk } from "@intentic/ui/chunk";
import { computed, defineAsyncComponent, onMounted, onUnmounted, provide, ref, unref, watch, watchPostEffect } from "vue";
import { isNavigationFailure, NavigationFailureType, RouterView, useRoute, useRouter } from "vue-router";
import { holdFirstScreenUntil } from "../lib/windows/firstScreenDrawn";
import { LOCAL_NAVIGATE_EVENT, LOCAL_PROJECT_ASK_EVENT, localFace, takeEarlyNavigation } from "../app/environments/local";
import { type LocalView, localHost } from "../app/environments/localHost";
import { useAccount } from "../client/auth/useAccount";
import { computerAgents, folderSurface } from "../client/sandbox/useDaemonRoutes";
import { useSandbox } from "../client/sandbox/useSandbox";
import { useAgents } from "../models/fleet/useAgents";
import SandboxSwitcher from "../features/sandbox/gates/SandboxSwitcher.vue";
import { heldLocalRoster, localRosterAtStart } from "../features/sandbox/gates/localRoster";
import { relistFromFolder } from "../features/sandbox/gates/switcherPlace";
import { localRailUnrolled } from "../models/home/masterRail";
import OtherSandboxes from "../shell/rail/OtherSandboxes.vue";
import { useRailMorph } from "../shell/rail/railMorph";
import CloseGuardDialog from "../features/workspace/tabs/CloseGuardDialog.vue";
import AccountPanel from "../shell/AccountPanel.vue";
import SkipToContent from "../shell/SkipToContent.vue";
import { railFrame } from "../shell/rail/railFrame";
import RailTile from "../shell/rail/RailTile.vue";
import { useFaceProcesses } from "../models/processes/faceProcesses";
import { LOCAL_PROCESS_PATH, processOnThisComputer } from "../models/processes/processAddress";
import { type ProcessTile, processTilesOf, sandboxesMade, setupSettled } from "../models/processes/processTiles";
import { switchableSandboxes } from "../models/sandbox/live/roster";
import ProcessTiles from "../parts/processes/ProcessTiles.vue";
import { registerBuiltin } from "../workbench/commands/builtinCommands";
import { useKeybindings } from "../workbench/commands/useKeybindings";
import { chatFills, chatTucked, showPage } from "../models/conversations/panel/chatPanelLayout";
import { PAGE_MARK, type PageMark } from "../shell/side/sideLayout";
import { useLayout } from "../workbench/window/useLayout";
import { uiLength } from "../workbench/window/uiScale";
import { useHeldAgentDraft } from "./agents/appHeldDraft";

import { navigatedPath } from "./appEvents";
import { arrivingRail, withoutRail } from "./railArrival";
import { takeFolderSwitches } from "./folderSwitch";
import LocalAccountTile from "./LocalAccountTile.vue";
import LocalMasterRail from "./LocalMasterRail.vue";
import LocalSectionPicker from "./LocalSectionPicker.vue";
import OsBar from "../shell/os/OsBar.vue";
import { osShell } from "../shell/os/osShell";
import { repairBadgeOf, repairHoldsRail } from "./repair/repairSession";
import { SANDBOX_SETUP_PATH } from "./setup/setupPath";
import { useUnsavedGuard } from "./unsaved/useUnsavedGuard";
import { useLocalProject } from "./useLocalProject";

// THE SHELL OF A DESKTOP WINDOW ON A FOLDER OF THIS COMPUTER: the sandbox shell's rail and page, holding what needs no
// sandbox and no account, and behaving as the sandbox shell's rail does (2026-11-10, the owner: This computer is viewed
// as a sandbox is). At the top, This computer's logo (the workspace's own SandboxSwitcher, a door to This computer's own
// page, Devices, as a sandbox's logo is a door to its settings) and under it the account's other sandboxes, a tile each
// while there are at most three, else folded into the workspace's own cluster (shell/rail/OtherSandboxes.vue), with the
// add tile after the tiles or in place of none; then Files, the
// folder itself, the browser whose pages run here (local/browser/), this computer's shells (local/terminal/), and every other view the app adds (Passwords, localHost.ts); at the foot, the account, the sandbox
// shell's own control (AccountPanel: Settings open in this window, Sign out leaves it on its folder), or the sign-in
// before there is one (LocalAccountTile). Where this computer runs agents, the chat stands at the right of every page,
// in the sandbox shell's own right-hand column (agents/LocalChat.vue), and the Agents tile opens the sandbox's own
// board. The cluster and Mod+Alt+H unroll the rail onto every sandbox (LocalMasterRail.vue), the sections going into the
// bookmark at its foot (LocalSectionPicker.vue), the change played as the workspace plays its own
// (shell/rail/railMorph.ts). The tiles are the sandbox shell's own (shell/rail/iconRail.css), so signing in changes what
// the rail holds, never what it is.

const t = useT();
const host = localHost();
const route = useRoute();
const router = useRouter();
const { user } = useAccount();
// The folder this window shows, as the editor knows it: the page is drawn anew for each (folderSwitch.ts).
const { activeSandboxId, sandboxes } = useSandbox();
const gridStyle = computed(() => railFrame());
// INTENTIC OS'S SCREEN (shell/os/osShell.ts): This computer under the same system bar as every sandbox's Space, its rail
// holding its own sections alone, since the bar lists the sandboxes and lights This computer.
const os = osShell();

interface Tile {
    readonly section: string;
    readonly to: string;
    readonly label: string;
    readonly badge?: ViewBadge;
}

// A view's tile, carrying its badge only while it has one.
const viewTile = (view: LocalView): Tile => {
    const tile: Tile = { section: view.section, to: `/${view.path}`, label: view.title() };
    const badge = view.badge?.value;
    return badge === undefined ? tile : { ...tile, badge };
};

// Prefix match, as the sandbox shell's: a file's path under Files keeps its tile lit.
const isActive = (to: string): boolean => route.path === to || route.path.startsWith(`${to}/`);

// Files first, as the sandbox shell ranks its workspace, then the app's views in the order it gives them; a view the app
// routes without a tile is left off the rail, and one whose tile comes and goes
// (Passwords) keeps it while the reader is on it, so the rail never loses the place they stand. This PC's own setup is
// Devices' (the app's view), not a tile of its own: the Agents tile that held it until 2026-10-12 had nothing else.
// The folder's way to a sandbox of its own has a tile of its own beside Files while the folder is on its way, and while
// the reader is on its page: the reader can go back to their files, and its mark says how far it is (setupView.ts).
const project = useLocalProject();
const setupTile = computed<Tile | undefined>(() => {
    if (host.project === undefined || (!project.inRail.value && !isActive(SANDBOX_SETUP_PATH))) {
        return undefined;
    }
    const tile: Tile = { section: `sandbox-setup`, to: SANDBOX_SETUP_PATH, label: t(`local.sandboxSetup.tile`, { name: localFace()?.name ?? `` }) };
    const badge = project.badge.value;
    return badge === undefined ? tile : { ...tile, badge };
});
// REPAIR'S TILE, temporary like the setup's: on the rail while the reader is on its page, and while it works or waits
// for their Allow, so they can go back to their files and return to it; gone once it rests and they have left. Its
// corner says which (repairSession.ts). Until 2026-10-22 Repair had no tile, and leaving its page lost the way back.
const REPAIR_PATH = localPath(`repair`);
const repairTile = computed<Tile | undefined>(() => {
    const repair = host.repair;
    if (repair === undefined || (!repairHoldsRail(repair.session.value) && !isActive(REPAIR_PATH))) {
        return undefined;
    }
    const tile: Tile = { section: `repair`, to: REPAIR_PATH, label: t(`local.repair.title`) };
    const badge = repairBadgeOf(repair.session.value);
    return badge === undefined ? tile : { ...tile, badge };
});
// AGENTS, first on the rail as the sandbox shell ranks them: this folder's conversations with the agents that run on
// this computer itself (local/agents/), drawn only where the window's sidecar runs any (computerAgents). It wears the
// board's own count of what waits on the reader.
const AGENTS_PATH = localPath(`agents`);
// A first message the app holds for this folder is taken to that page as the window comes up (agents/appHeldDraft.ts).
useHeldAgentDraft();
const { attention } = useAgents();
const agentsTile = computed<Tile | undefined>(() => {
    if (!computerAgents.value && !isActive(AGENTS_PATH)) {
        return undefined;
    }
    const tile: Tile = { section: `agents`, to: AGENTS_PATH, label: t(`local.agents.title`) };
    const waiting = attention.value;
    return waiting > 0 ? { ...tile, badge: { count: waiting, tooltip: t(`agents.agentsTile.needYou`, { count: waiting }, waiting) } } : tile;
});
// This computer's own page (the view the app marks `logo`, Devices) has no tile: the logo above is its door.
// THE CHAT, AT THE RIGHT OF EVERY PAGE, as a sandbox's shell stands it (local/agents/LocalChat.vue): wherever this
// computer runs agents. The column's width is written onto the grid as the sandbox shell writes it (ShellDesktop.vue
// `--side-width`), the chat's own stored width, or none while it is tucked away into its bookmark, so a drag of its edge
// restyles the grid alone. Its code arrives only then: a window whose computer runs no agents holds none of the chat in
// memory. _(2026-12-08) It also waited for the reader to turn agents on for this computer (local/agents/LocalAgents.vue
// says why that step went)._
const loadLocalChat = () => import(`./agents/LocalChat.vue`);
const LocalChat = defineAsyncComponent(() => loadChunk(loadLocalChat));
// INTENTIC OS'S SCREEN GONE INTO THIS COMPUTER WITH NOTHING OPENED YET (LocalDesktop.vue): the rail over the wallpaper,
// and no chat beside it until something is opened from the rail, as a sandbox's Space stands (shell/ShellDesktop.vue).
const nothingOpen = computed(() => route.name === `local-desktop`);
const chatBeside = computed(() => computerAgents.value && !nothingOpen.value);

// THE SCREEN THIS WINDOW IS FIRST SEEN WITH (lib/windows/firstScreenDrawn.ts): the app swaps it in for the workspace once
// its page says it is drawn, so what would otherwise come in a moment later is waited for first. The rail's sandboxes,
// from the app's record (main.ts waits on it before mounting, though not for good); and the chat's column, which
// stands beside every page once this computer runs agents, known only once the folder's sidecar has said hello, and
// then drawn by a chunk of its own. Until 2026-11-29 both came in after the window was on screen: the page beside the
// rail narrowed under the reader.
if (heldLocalRoster.value === undefined) {
    holdFirstScreenUntil(localRosterAtStart());
}
const sidecarHeard = (): Promise<void> =>
    folderSurface.value
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
              const stop = watch(folderSurface, (heard) => {
                  if (heard) {
                      stop();
                      resolve();
                  }
              });
          });
// The hello is watched for from here, while the shell is being built, so the watch goes with the shell.
const chatSettled = async (heard: Promise<void>): Promise<void> => {
    await heard;
    if (computerAgents.value) {
        await loadChunk(loadLocalChat);
    }
};
if (host.agents !== undefined) {
    holdFirstScreenUntil(chatSettled(sidecarHeard()));
}
const layout = useLayout();
const shellEl = ref<HTMLElement>();
const chatColumn = computed(() => (chatTucked.value ? 0 : (layout.liveChatWidth.value ?? layout.chatFitWidth.value)));
watchPostEffect(() => {
    shellEl.value?.style.setProperty(`--side-width`, chatBeside.value ? uiLength(chatColumn.value) : `0px`);
});
const tiles = computed<readonly Tile[]>(() => [
    ...(agentsTile.value === undefined ? [] : [agentsTile.value]),
    { section: `workspace`, to: localPath(`files`), label: t(`shared.files`) },
    ...(host.browser === undefined ? [] : [{ section: `browsers`, to: localPath(`browser`), label: t(`local.browser.title`) }]),
    ...(host.terminals === undefined ? [] : [{ section: `terminal`, to: TERMINAL_PATH, label: t(`shared.terminal`) }]),
    ...(setupTile.value === undefined ? [] : [setupTile.value]),
    ...(repairTile.value === undefined ? [] : [repairTile.value]),
    ...host.views.filter((view) => view.logo !== true && (unref(view.inRail) !== false || isActive(`/${view.path}`))).map(viewTile),
]);
// The chat covering the page, as in a sandbox's shell (chatPanelLayout.ts `chatFills`): the page hidden and inert under
// it, its spine named by its tile (shell/side/PageSpine.vue), and any navigation giving it back, a press on the tile of the
// page already on screen included.
const pageCovered = computed(() => chatBeside.value && chatFills.value);
const pageMark = computed<PageMark | undefined>(() => {
    const tile = tiles.value.find((candidate) => isActive(candidate.to));
    return tile === undefined ? undefined : { title: tile.label, section: tile.section };
});
provide(PAGE_MARK, pageMark);
onUnmounted(
    router.afterEach((to, from, failure) => {
        const visit = failure === undefined ? to.path !== from.path : isNavigationFailure(failure, NavigationFailureType.duplicated);
        if (visit && pageCovered.value) {
            showPage();
        }
    }),
);
// THE PROCESSES UNDER WAY, the same group Home's rail wears (parts/processes/ProcessTiles.vue): this PC's setup, a sandbox's,
// a sign-in, Docker, another folder's sandbox, a machine of ours started from Home. Each opens its page here, in this window
// (local/process/LocalProcess.vue), and is answered here. This folder's own way to a sandbox and Repair keep the tiles above,
// whose pages say more than the shared one.
const processes = useFaceProcesses();
const processShown = computed(() =>
    route.path.startsWith(`${LOCAL_PROCESS_PATH}/`) ? decodeURIComponent(route.path.slice(LOCAL_PROCESS_PATH.length + 1)) : undefined,
);
// A setup that finished for a sandbox this rail already draws is that sandbox's tile, not a second one with its letters and
// a check (processTiles.ts `setupSettled`), unless its page is the one on screen, whose tile stays lit under the reader.
const listed = computed(() => new Set(switchableSandboxes(sandboxes.value).map((box) => box.id)));
const processTiles = computed(() =>
    processTilesOf(
        processes.list.value,
        (report) =>
            report.kind === `repair` ||
            (report.kind === `folder-setup` && report.folder === localFace()?.path) ||
            (report.id !== processShown.value && setupSettled(report, listed.value)),
    ),
);
// A SANDBOX MADE FROM HERE JOINS THE RAIL AS IT REPORTS IN (2026-12-08): its row was on the account's list from Create, with
// no `lastSeenAt` yet, so no rail drew it, and this window asked for the list only as its rail mounted; the owner made a
// sandbox here and had to press F5 to see it. Its setup ending (done, or put away by the app once done) asks again.
watch(
    () => processes.list.value,
    (now, before) => {
        if (sandboxesMade(before ?? [], now).length > 0) {
            void relistFromFolder();
        }
    },
);
const openProcess = (tile: ProcessTile): void => {
    if (processShown.value !== tile.id) {
        void router.push(processOnThisComputer(tile.id));
    }
};
const tileLabel = (tile: Tile): string => [tile.label, tile.badge?.tooltip, tile.badge?.running].filter((part) => part !== undefined && part !== ``).join(` · `);

// THE KEYBOARD, the workspace's own: one dispatcher over the one command registry (useKeybindings.ts), so every chord
// this window answers is a command the person's keymap and Settings › Keyboard reach, as in the workspace. The commands
// are the parts' own: the switcher's Alt+1…9 (useSwitchCommands.ts), the account menu's, Files' finding and closing,
// and here, Alt+↑/↓ over this rail's tiles. Until 2026-10-21 a local window had a keydown listener of its own per part.
useKeybindings();
const cycleSection = (delta: number): void => {
    const list = tiles.value;
    const at = list.findIndex((tile) => isActive(tile.to));
    const next = list[(at + delta + list.length) % list.length];
    if (next !== undefined && !isActive(next.to)) {
        void router.push(next.to);
    }
};
// ALL SANDBOXES, the cluster's press by keyboard as in the workspace (shell/commands/useHomeCommand.ts): it unrolls the
// rail around the page on screen, and pressed again folds it back onto This computer.
const toggleRail = (): void => {
    localRailUnrolled.value = !localRailUnrolled.value;
};
// THE RAIL IT ARRIVES WITH: the workspace's This computer press names the rail it had (local/railArrival.ts), so the
// window comes up wearing the same one. A window built for that press reads it off its first address, before it draws;
// one already up hears it with the route the app sends (`onNavigate`), set without the morph, since nobody pressed
// anything on this rail. Until 2026-11-11 the window kept its last rail, folded until it had once been unrolled, so the
// first press from the workspace's unrolled rail landed on a rail of another shape.
const arrived = arrivingRail(route.query);
if (arrived !== undefined) {
    localRailUnrolled.value = arrived;
    void router.replace({ path: route.path, query: withoutRail(route.query), hash: route.hash });
}
let railArriving = false;
const arriveWithRail = (unrolled: boolean | undefined): void => {
    if (unrolled !== undefined && unrolled !== localRailUnrolled.value) {
        railArriving = true;
        localRailUnrolled.value = unrolled;
    }
};
// One rail, folded or unrolled, played as the workspace's is: each sandbox flies out of the cluster to its tile and each
// section into the bookmark, or back.
const railNav = ref<HTMLElement | null>(null);
useRailMorph(
    () => railNav.value,
    localRailUnrolled,
    () => {
        const quiet = railArriving;
        railArriving = false;
        return quiet;
    },
);
// The terminal's own chord, a page here rather than a panel: there, and back to the page it was pressed on.
const TERMINAL_PATH = localPath(`terminal`);
let beforeTerminal = localPath(`files`);
const toggleTerminal = (): void => {
    if (isActive(TERMINAL_PATH)) {
        void router.push(beforeTerminal);
        return;
    }
    beforeTerminal = route.fullPath;
    void router.push(TERMINAL_PATH);
};
let sectionCommands: readonly Disposable[] = [];
onMounted(() => {
    sectionCommands = [
        registerBuiltin(`view.previousSection`, () => cycleSection(-1)),
        registerBuiltin(`view.nextSection`, () => cycleSection(1)),
        ...(os ? [] : [registerBuiltin(`view.home`, toggleRail)]),
        ...(host.terminals === undefined ? [] : [registerBuiltin(`terminal.toggle`, toggleTerminal)]),
    ];
});
onUnmounted(() => {
    for (const command of sectionCommands) {
        command.dispose();
    }
    sectionCommands = [];
});

// The app showing this window for a reason of its own (a setup handed over, the tray's agent row) names the screen it
// is for; only a route of this shell is taken, anything else leaves the reader where they are. The workspace's own press
// carries the rail it had as well, worn before the screen changes.
const onNavigate = (event: Event): void => {
    const path = navigatedPath(event);
    const asked = path === undefined ? undefined : router.resolve(path);
    if (asked === undefined || asked.matched.length === 0) {
        return;
    }
    arriveWithRail(arrivingRail(asked.query));
    const target = router.resolve({ path: asked.path, query: withoutRail(asked.query), hash: asked.hash }).fullPath;
    if (route.path !== target) {
        void router.push(target);
    }
};
// The app asking this window for its folder's sandbox (its project.rs `start`, for "Work on this with an agent" asked by
// link): the folder's page for it, from whichever screen the reader is on.
const onAskProject = (): void => project.ask((path) => void router.push(path));
onMounted(() => {
    window.addEventListener(LOCAL_NAVIGATE_EVENT, onNavigate);
    window.addEventListener(LOCAL_PROJECT_ASK_EVENT, onAskProject);
    // One said while the page still booted, kept for this moment (local.ts `holdEarlyNavigation`).
    const early = takeEarlyNavigation();
    if (early !== undefined) {
        onNavigate(new CustomEvent(LOCAL_NAVIGATE_EVENT, { detail: early.detail }));
    }
});
onUnmounted(() => {
    window.removeEventListener(LOCAL_NAVIGATE_EVENT, onNavigate);
    window.removeEventListener(LOCAL_PROJECT_ASK_EVENT, onAskProject);
});

// THE WINDOW'S CLOSE, asked about from whichever screen it is on: unsaved edits outlive Files (the buffers are the
// folder's, not the page's), so a close the app holds back for them is answered here, where the shell stands for the
// window's whole life. Held by Files until 2026-10-12, a folder window left on Devices or Settings with an edit
// unsaved ignored its × and Alt+F4 until the reader went back to Files.
const { asking: closeAsked, question: closeQuestion, closeAnyway: closeWindow, keepOpen: keepWindow } = useUnsavedGuard();

// Another folder in this window's place moves the page in place while the shell is up; before it is, the app reloads.
let stopTaking: (() => void) | undefined;
onMounted(() => {
    stopTaking = takeFolderSwitches();
});
onUnmounted(() => stopTaking?.());
</script>

<template>
    <div ref="shellEl" class="local-shell grid h-screen overflow-hidden bg-canvas text-content" :class="{ 'local-shell-os': os }" :style="gridStyle">
        <SkipToContent />
        <nav
            ref="railNav"
            class="icon-rail icon-rail-frame flex flex-col items-center bg-card"
            :data-rail="localRailUnrolled && !os ? `unrolled` : `folded`"
            data-area="rail"
            style="grid-area: rail"
        >
            <!-- Unrolled: This computer, then every sandbox, as the workspace's unrolled rail wears them. -->
            <LocalMasterRail v-if="localRailUnrolled && !os" />
            <template v-else>
                <!-- Top of the rail, as the sandbox shell's: the place this window shows (a door to its own page), and the
                     account's other sandboxes folded under it (other folders are Files' folder menu). On Intentic OS both
                     are the bar's, and the rail starts at the sections. -->
                <template v-if="!os">
                    <SandboxSwitcher />
                    <OtherSandboxes />
                    <span class="my-1 icon-rail-divider h-px bg-line"></span>
                </template>

                <div class="icon-rail-nav scrollbar-none flex flex-col items-center overflow-y-auto overscroll-contain">
                    <!-- The sandbox shell's corners, drawn the same: a badge for news, a spinning mark for work in flight. -->
                    <RailTile
                        v-for="tile in tiles"
                        :key="tile.to"
                        :section="tile.section"
                        :to="tile.to"
                        :label="tileLabel(tile)"
                        :badge="tile.badge"
                        :active="isActive(tile.to)"
                        :data-rail-key="`section:${tile.to}`"
                        data-rail-into="sections"
                    />
                </div>
            </template>

            <!-- What runs meanwhile, the group Home's rail wears too; each opens its page in this window. -->
            <ProcessTiles :tiles="processTiles" :selected="processShown" @open="openProcess" />

            <!-- At the foot, where the sandbox shell keeps the account: the same control, or the sign-in that brings one;
                 above it while unrolled, the bookmark the sections went into. -->
            <div class="mt-auto flex flex-col items-center" style="gap: var(--icon-rail-gap)">
                <LocalSectionPicker v-if="localRailUnrolled && !os" :sections="tiles" :active="isActive" />
                <!-- On Intentic OS the account stands at the bar's right end instead. -->
                <template v-if="!os">
                    <AccountPanel v-if="user !== null" />
                    <LocalAccountTile v-else />
                </template>
            </div>
        </nav>

        <OsBar v-if="os">
            <template #signIn>
                <span class="icon-rail-tile flex shrink-0 items-center justify-center"><LocalAccountTile /></span>
            </template>
        </OsBar>

        <main
            :id="pageCovered ? undefined : `main-content`"
            tabindex="-1"
            class="icon-rail-page relative flex min-w-0 flex-col overflow-hidden bg-canvas"
            :class="{ invisible: pageCovered }"
            :inert="pageCovered ? true : undefined"
            data-area="main"
            style="grid-area: workspace"
        >
            <div class="min-h-0 flex-1 overflow-auto">
                <!-- Keyed by the folder: one pointed at in this window's place gets a page of its own, not the last one's
                     search, selection and layout (folderSwitch.ts). -->
                <RouterView v-slot="{ Component }">
                    <component :is="Component" :key="activeSandboxId" />
                </RouterView>
            </div>
        </main>
        <!-- The chat in the right-hand column, with its quick bar over the page while tucked: where agents run here. -->
        <LocalChat v-if="chatBeside" />
        <!-- The window's close, held back for unsaved edits: asked over any screen, Files or not. -->
        <CloseGuardDialog :open="closeAsked" :question="closeQuestion" @cancel="keepWindow" @confirm="closeWindow" />
    </div>
</template>

<style scoped>
/* Not inherited, as the sandbox shell registers it: written on every frame of a drag of the chat's edge. */
@property --side-width {
    syntax: "*";
    inherits: false;
}

.local-shell {
    /* The sandbox shell's three columns: the chat's is 0 wide where no agents run here (LocalChat.vue). */
    grid-template-columns: var(--icon-rail-width) minmax(0, 1fr) minmax(0, var(--side-width, 0px));
    /* One explicit row, so a stray element landing in an implicit row can't starve 1fr to zero height. */
    grid-template-rows: minmax(0, 1fr);
    grid-template-areas: "rail workspace side";
}

/* Intentic OS's screen, as the sandbox shell lays it (shell/ShellDesktop.vue `.shell-os`). */
.local-shell-os {
    grid-template-rows: auto minmax(0, 1fr);
    grid-template-areas:
        "bar bar bar"
        "rail workspace side";
}
</style>
