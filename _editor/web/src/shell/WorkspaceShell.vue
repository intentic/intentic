<script setup lang="ts">
import { loadChunk, useDevice } from "@intentic/ui";
import { computed, defineAsyncComponent, onMounted, onUnmounted, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { trackAsks } from "../features/asks/useBoardAsks";
import { trackFindings } from "../features/inbox/useOwedFindings";
import { watchAgentsScope } from "../models/fleet/board/agentsTile";
import { useExtensionHost } from "../extension-host/useExtensionHost";
import { useMainWindow } from "../workbench/window/mainWindow";
import { onScreenHome, screenPageOf } from "../models/sandbox/devices/remote/screenPlaces";
import { openInWorkspace, openWorkspaceRef } from "../models/workspace/files/openFileRef";
import { openBrowsersBeside } from "../workbench/browsers/browsersSurface";
import { parseTabKey } from "../workbench/browsers/browsersPaths";
import { revealSideView } from "../workbench/side/sideViews";
import { nearLoaders } from "./prefetch/doorWarmth";
import { prefetchViewsAtIdle } from "./prefetch/prefetch";
import { warmOfflineCopy } from "../workbench/offline/appWorker";
import { useChat } from "../models/conversations/run/useChat";
import { mobileChatPath } from "../lib/routes/phoneScreens";
import { here, isPage, page } from "../lib/routes/links";
import { registeredViews } from "../workbench/views/registry";
import { useGuestFence } from "./guestFence";
import SkipToContent from "./SkipToContent.vue";
import { markBoot } from "../app/perf/boot";
import { useBrowserBar } from "./browserBar";
import { announceBrowserSandbox } from "../app/environments/presence/intenticBrowser";
import { activeSandboxId } from "../app/storage/activeSandbox";
import {
    ADD_SANDBOX_QUERY,
    ADD_SANDBOX_VALUE,
    addSandboxAsked,
    addSandboxGeneration,
    addSandboxKept,
    askAddSandbox,
    homeAskPath,
    newSandboxAsked,
    setAddSandboxWarmer,
    useAddsOnHome,
} from "../models/sandbox/addSandbox";
import { removeSandboxNeeded } from "../models/sandbox/removal/removeSandbox";
import { conversationSettingsAsk } from "../models/fleet/presses/conversationSettings";
import { undoLandedAsk } from "../models/fleet/presses/undoLanded";
import { shareLinkAsk } from "../models/share-links/shareLinkAsk";
import { installAsk } from "../models/install/installAsk";
import { sendToAsk } from "../models/send-to/sendToAsk";
import { isInstalling } from "../features/run/apps/install/installing";
import { shownChanges } from "../models/workspace/changes/shownChanges";
import { followedSetups, newSandboxBusy, newSandboxGeneration, newSandboxShownBy, setupToTakeUp } from "../features/home/newSandbox/newSandbox";
import { tellHomeRuns } from "../features/home/homeProcesses";
import { useAuth } from "../client/auth/useAuth";
import { useSandbox } from "../client/sandbox/useSandbox";
import { signInAt } from "../lib/routes/signIn";
import { loadShellDesktop, loadShellMobile } from "./shellChunks";
import { holdFirstScreenUntil } from "../lib/windows/firstScreenDrawn";

// Persistent post-login chrome, split by form factor: ShellDesktop (rail, side panel, terminal) under a
// pointer, ShellMobile (a rail on the board, full-screen views) below 768px. State lives in module composables, so
// the breakpoint swap doesn't restart it; liveness and the panels mount above the router (WorkspaceRuntime.vue).

const ShellDesktop = defineAsyncComponent(() => loadChunk(loadShellDesktop));
const ShellMobile = defineAsyncComponent(() => loadChunk(loadShellMobile));
// Not fetched with the shell, but warmed ahead of the first "Add sandbox" (models/sandbox/addSandbox.ts `warmAddSandbox`):
// at idle after the views, and as a pointer rests on a way to the press.
const loadAddSandboxDialog = () => import(`../features/setup/add/AddSandboxDialog.vue`);
// Home's new sandbox's run (features/home/newSandbox/newSandbox.ts), which puts its dialog up.
const loadNewSandboxHost = () => import(`../features/home/newSandbox/NewSandboxHost.vue`);
const AddSandboxDialog = defineAsyncComponent(() => loadChunk(loadAddSandboxDialog));
// The window's one Remove sandbox dialog (models/sandbox/removal/removeSandbox.ts): fetched on the first ask, then kept mounted,
// so a removal's run and its closing fade outlive the page that asked, which removing the sandbox on screen takes away.
const RemoveSandboxHost = defineAsyncComponent(() => loadChunk(() => import(`../features/sandbox/gates/removal/RemoveSandboxHost.vue`)));
const NewSandboxHost = defineAsyncComponent(() => loadChunk(loadNewSandboxHost));
// The window's one Share dialog (models/share-links/shareLinkAsk.ts), fetched on the first Share pressed anywhere.
const ShareLinkHost = defineAsyncComponent(() => loadChunk(() => import(`../features/share-links/ShareLinkHost.vue`)));
// Its one "Send to…" (models/send-to/sendToAsk.ts), likewise.
const SendToHost = defineAsyncComponent(() => loadChunk(() => import(`../features/send-to/SendToHost.vue`)));
// Its one install sheet (models/install/installAsk.ts), and the installs that go on once it is put away.
const InstallHost = defineAsyncComponent(() => loadChunk(() => import(`../features/run/apps/install/InstallHost.vue`)));
// Its one set of changed files read over a page (models/workspace/changes/shownChanges.ts), likewise.
const ShownChangesHost = defineAsyncComponent(() => loadChunk(() => import(`../features/workspace/changes/shown/ShownChangesHost.vue`)));
// Its one dialog of a conversation's settings (models/fleet/presses/conversationSettings.ts), likewise.
const ConversationSettingsHost = defineAsyncComponent(() => loadChunk(() => import(`../features/agents/settings/ConversationSettingsHost.vue`)));
// Its one question about taking landed work back out (models/fleet/presses/undoLanded.ts), likewise.
const UndoLandedHost = defineAsyncComponent(() => loadChunk(() => import(`../features/agents/undo/UndoLandedHost.vue`)));

const { mobile } = useDevice();
// The chrome is the screen the desktop app's workspace face is first seen with: its rail and its columns, drawn by a
// chunk of its own a moment after this shell mounts, which the app waits for before swapping the face in
// (lib/windows/firstScreenDrawn.ts). Asked here as the shell is built; the component below gets the same module.
holdFirstScreenUntil(loadChunk(mobile.value ? loadShellMobile : loadShellDesktop));
// Boot installed third-party extensions once the sandbox is reachable (idempotent across shell remounts).
useExtensionHost();
// A guest is kept to the screens the daemon answers it on.
useGuestFence();
// This page's tab in Intentic Browser is called by the sandbox it is on. From here on: the route has chosen it by now.
watch(activeSandboxId, announceBrowserSandbox, { immediate: true });
useBrowserBar();
// The agents tile's inputs and a placed-elsewhere chat's read marker; shared so both chromes need only one watch.
watchAgentsScope();
trackAsks();
trackFindings();
const addsOnHome = useAddsOnHome();
// The chunk this window's "Add sandbox" will need: Home's run on a desktop, the shell's dialog where there is no Home.
const loadAddSandbox = async (): Promise<void> => {
    await (addsOnHome() ? loadNewSandboxHost() : loadAddSandboxDialog());
};
setAddSandboxWarmer(loadAddSandbox);
// Pulls the code of what is one click away in the background once the shell is up (idempotent); see shell/prefetch/prefetch.ts.
// Also asks the service worker at idle to cache this build's hub sections and remaining views on disk without
// evaluating them on the main thread, so a platform outage doesn't leave unvisited settings views unable to load.
const router = useRouter();
const walkViews = (): void => prefetchViewsAtIdle({ near: () => nearLoaders(router), extra: [{ load: loadAddSandbox }] });
onMounted(() => {
    walkViews();
    warmOfflineCopy();
});
// An extension's views register once the sandbox has listed it, which is after the walk of the app's own.
watch(registeredViews, walkViews);
onMounted(() => markBoot(`shell`));
const route = useRoute();
const { user } = useAuth();

// Runs an errand a popped-out panel can't: opening a file, showing something beside, or taking a route. Announced only
// from here, since only a mounted shell can promise there's somewhere to put it (mainWindow.ts).
useMainWindow((errand) => {
    if (errand.kind === `file`) {
        void (errand.home === true ? openInWorkspace : openWorkspaceRef)(errand.path, errand.line, errand.scope);
    } else if (errand.kind === `browsers`) {
        openBrowsersBeside(router, errand.tab === undefined ? undefined : parseTabKey(errand.tab));
    } else if (errand.kind === `side`) {
        revealSideView(errand.view, errand.input, { keep: errand.keep });
    } else {
        void router.push(errand.path);
    }
});
// A computer's screen handed back from a window of its own ("Bring back", screenPlaces.ts): onto its full page here.
onUnmounted(onScreenHome((at) => void router.push(screenPageOf(at))));

// Route guards only fire on navigation, not a live resize, so growing past the breakpoint on a
// mobile-only page (menu, terminal) bounces to the workspace; shrinking off full-screen chat lands on the same
// conversation's phone screen, as the /chat guard would have.
watch(mobile, (isMobile) => {
    if (!isMobile && (isPage(route, `menu`) || isPage(route, `terminal`))) {
        void router.push(here(page.workspace()));
    }
    if (isMobile && isPage(route, `chat`)) {
        void router.replace(mobileChatPath(useChat().active.value.conversationId));
    }
});

// THE ASK FOR A NEW SANDBOX AS AN ADDRESS: every press on a desktop (models/sandbox/addSandbox.ts), the desktop app's
// folder window handing its "Add sandbox" here (switcherPlace.ts), a sign-in coming back. On a desktop it is Home's own
// address while the new sandbox's dialog or page is up, so it stays, and anywhere else it is taken to Home. Where there is no Home
// to make it on, the dialog opens over the workspace and the address loses its ask, so a reload does not raise it again.
// Signed out, the ask waits in the address for the sign-in; in the desktop app that sign-in is a dialog over this same
// view (features/auth/signInDialog.ts), so the account arriving is what answers it, not a navigation.
watch(
    () => [route.query[ADD_SANDBOX_QUERY], route.name, mobile.value, user.value !== null] as const,
    ([value, name, _mobile, signedIn]) => {
        if (value !== ADD_SANDBOX_VALUE) {
            return;
        }
        if (!signedIn) {
            // With everything it named: a machine of ours asked for is still asked for once signed in.
            void router.replace(signInAt(homeAskPath(route.query)));
            return;
        }
        if (addsOnHome()) {
            if (name !== `home`) {
                void router.replace(homeAskPath(route.query));
            }
            return;
        }
        askAddSandbox();
        const { [ADD_SANDBOX_QUERY]: _asked, ...rest } = route.query;
        void router.replace({ query: rest });
    },
    { immediate: true },
);
// The new sandbox's run is held here, above Home, so another tile pressed or a sandbox entered meanwhile leaves it going,
// and its dialog stands over whatever screen the press was made on; a fresh host for each run, and none once a run has
// ended and nothing asks for one. A setup still under way as the page loaded asks for one too, to be taken up again.
const sandbox = useSandbox();
const takesUp = computed(() => setupToTakeUp(sandbox.sandboxes.value, followedSetups.value) !== undefined);
const newSandboxHosted = computed(
    () => user.value !== null && (newSandboxBusy.value || (!mobile.value && (newSandboxShownBy(route) || newSandboxAsked.value || takesUp.value))),
);
// Home's own runs, told to the desktop app so This computer draws them beside its own (features/home/homeProcesses.ts).
tellHomeRuns();

// A dead sandbox no longer bounces the shell to /setup, which now only creates a new one.
// SandboxSwitcher and the liveness probe handle switching or adding one instead.
</script>

<template>
    <SkipToContent />
    <ShellMobile v-if="mobile" />
    <ShellDesktop v-else />
    <!-- Up while asked, and held from its Create until its run is over, the dialog put away or not (addSandbox.ts). -->
    <AddSandboxDialog v-if="addSandboxAsked || addSandboxKept" :key="addSandboxGeneration" />
    <RemoveSandboxHost v-if="removeSandboxNeeded" />
    <NewSandboxHost v-if="newSandboxHosted" :key="newSandboxGeneration" />
    <ShareLinkHost v-if="shareLinkAsk" />
    <SendToHost v-if="sendToAsk" />
    <InstallHost v-if="installAsk || isInstalling" />
    <ShownChangesHost v-if="shownChanges" />
    <ConversationSettingsHost v-if="conversationSettingsAsk" />
    <UndoLandedHost v-if="undoLandedAsk" />
</template>
