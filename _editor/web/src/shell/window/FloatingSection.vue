<!-- Whole window for a popped-out panel of one sandbox (`/s/<sandbox>/floating/chat`, `…/terminal`, `…/browsers`). -->
<script setup lang="ts">
import { loadChunk, useDevice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, defineAsyncComponent, onMounted, onUnmounted, useTemplateRef, watch, watchEffect } from "vue";
import { useRoute, useRouter } from "vue-router";
import { parseFloatingPath } from "@intentic/sandbox-contract/app-routes";
import { toFloating } from "../../lib/routes/links";
import { closeOwnWindow } from "../../app/environments/desktop";
import { useExtensionHost } from "../../extension-host/useExtensionHost";
import { useKeybindings } from "../../workbench/commands/useKeybindings";
import { useShellCommands } from "../commands/useShellCommands";
import { claimFloating, type FloatingPanel } from "../../workbench/window/floating";
import { handOffToMainWindow, sendLinkToMainWindow } from "../../workbench/window/mainWindow";
import { markBrowsersOpened } from "../../workbench/browsers/browsersSurface";
import { ACTIVE_KEY } from "../../app/storage/activeSandbox";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { useLayout } from "../../workbench/window/useLayout";
import { browsersSlot, chatFullSlot, terminalSlot } from "../../workbench/window/panelSlots";
import { uiLength } from "../../workbench/window/uiScale";
import { registerCoreSideViews } from "../side/coreSideViews";
import { sideDocked } from "../../workbench/side/sideTabs";
import { shownSideTabs } from "../../workbench/side/sideViews";
import SidePanel from "../side/SidePanel.vue";
import FloatingBoard from "./FloatingBoard.vue";
import { conversationSettingsAsk } from "../../models/fleet/presses/conversationSettings";
import { undoLandedAsk } from "../../models/fleet/presses/undoLanded";
import { shareLinkAsk } from "../../models/share-links/shareLinkAsk";
import { installAsk } from "../../models/install/installAsk";
import { sendToAsk } from "../../models/send-to/sendToAsk";
import { isInstalling } from "../../features/run/apps/install/installing";

// The window's one Share dialog, as the shell draws it in the main window: a popped-out chat's pages, file chips and menus
// ask it too, and this window has no shell around it.
const ShareLinkHost = defineAsyncComponent(() => loadChunk(() => import(`../../features/share-links/ShareLinkHost.vue`)));
const SendToHost = defineAsyncComponent(() => loadChunk(() => import(`../../features/send-to/SendToHost.vue`)));
const InstallHost = defineAsyncComponent(() => loadChunk(() => import(`../../features/run/apps/install/InstallHost.vue`)));
const ConversationSettingsHost = defineAsyncComponent(() => loadChunk(() => import(`../../features/agents/settings/ConversationSettingsHost.vue`)));
const UndoLandedHost = defineAsyncComponent(() => loadChunk(() => import(`../../features/agents/undo/UndoLandedHost.vue`)));

const route = useRoute();
const layout = useLayout();

// The route's regex admits only these three, so this is a read rather than a validation.
const panel = route.params[`panel`] as FloatingPanel;

const t = useT();
// Read inside the effect, so the window's title follows a language switch.
const titles = (): Record<FloatingPanel, string> => ({
    chat: `Intentic · ${t(`shared.chat`)}`,
    terminal: `Intentic · ${t(`shared.terminal`)}`,
    browsers: `Intentic · ${t(`shared.browsers`)}`,
});
watchEffect(() => {
    document.title = titles()[panel];
});

// Two of the three are conditional surfaces in the main window (terminal open/closed, browsers looked-at-or-not);
// standing in this window IS the ask, or a floating window would publish a slot nothing ever mounts into.
if (panel === `terminal`) {
    layout.setTerminalOpen(true);
}
if (panel === `browsers`) {
    markBrowsersOpened();
}

// The window going away once its claim has let go. A browser ignores `window.close()` for a window the script didn't
// open (the desktop app closes its own by link instead), so the fallback is to become an ordinary window: by loading the
// app again rather than navigating there, since a floating window started only its panel's part of the session runtime
// (lib/windows/windowRole.ts), and an ordinary window needs all of it.
const close = (): void => {
    closeOwnWindow();
    globalThis.location.replace(import.meta.env.BASE_URL);
};

const handBack = claimFloating(panel, close);

// Closing the panel from inside its own window docks it — its x can't mean "leave an empty window".
if (panel === `terminal`) {
    watch(layout.terminalOpen, (open) => {
        if (!open) {
            handBack();
        }
    });
}

// Links lead out of here, not through here: a followed link would replace the panel on this window with an app
// view. Every in-app link goes to the main window instead (opening one if none exists). On the document, in
// capture, so it beats RouterLink's own click handler.
onMounted(() => document.addEventListener(`click`, sendLinkToMainWindow, true));
onUnmounted(() => document.removeEventListener(`click`, sendLinkToMainWindow, true));
// So does a navigation a press makes in code (the board's way into an agent's review, a card's double-click): this window
// keeps its panel, and the app's own window goes there.
const router = useRouter();
onUnmounted(
    router.beforeEach((to) => {
        if (parseFloatingPath(to.path) !== undefined) {
            return true;
        }
        handOffToMainWindow({ kind: `route`, path: to.fullPath });
        return false;
    }),
);

// Following the workspace: which sandbox is active is one localStorage fact per origin, and `storage` is the
// browser's cross-window notification. A floating panel must follow the main window's switch, or it would diverge, and
// its address says which sandbox it shows, so it follows too.
const followSandbox = (event: StorageEvent): void => {
    if (event.key === ACTIVE_KEY && event.newValue !== null && event.newValue !== useSandbox().activeSandboxId.value) {
        useSandbox().select(event.newValue);
        void router.replace(toFloating(event.newValue, panel));
    }
};
onMounted(() => window.addEventListener(`storage`, followSandbox));
onUnmounted(() => window.removeEventListener(`storage`, followSandbox));

// The palette and shortcut dispatcher, installed here since the desktop shell only installs them for its own
// window: F9 must still dock a floating chat. Mutually exclusive with the shell by route, so nothing
// double-registers.
useShellCommands();
useKeybindings();

// A popped-out chat stands where it stands in the main window: the Agents board on its left (FloatingBoard.vue), the
// board being the list of chats there as it is here, and a side panel of its own on its right, where the checklist and
// usage strip stood: a file or the running app the chat names is looked at here, beside the conversation that named it,
// rather than in the main window behind this one. Under the phone breakpoint there is room for neither, and references go
// to the main window.
const { mobile } = useDevice();
if (panel === `chat`) {
    // What that panel draws a file with is an extension's viewer (video, audio, pictures, PDF, Office), and a side view
    // may be one too: without a host of its own this window has none, and every such file opens on "Preview isn't
    // available". Idempotent, and exclusive with the shell's by route, like the commands above.
    useExtensionHost();
    registerCoreSideViews();
    watch(mobile, (narrow) => (sideDocked.value = !narrow), { immediate: true });
    onUnmounted(() => (sideDocked.value = false));
}
const sideShown = computed(() => panel === `chat` && !mobile.value && shownSideTabs.value.length > 0);
const boardShown = computed(() => panel === `chat` && !mobile.value);
const layoutStyle = computed(() => ({
    gridTemplateAreas: `"board chat side"`,
    gridTemplateColumns: `auto minmax(0, 1fr) ${sideShown.value ? uiLength(layout.floatingSideWidth.value) : `0px`}`,
    gridTemplateRows: `1fr`,
}));

const slot = useTemplateRef(`slot`);
const dockRef = computed(() => (panel === `chat` ? chatFullSlot : panel === `terminal` ? terminalSlot : browsersSlot));
onMounted(() => {
    dockRef.value.value = slot.value;
});
onUnmounted(() => {
    dockRef.value.value = null;
});
</script>

<template>
    <!-- The chat panel styles itself with `grid-area: chat`, so its slot's parent must be a grid with that area; the board
         takes `board` left of it and the side panel `side` right of it. The other two fill a plain flex column. -->
    <div v-if="panel === `chat`" class="grid h-screen w-screen overflow-hidden" :style="layoutStyle">
        <FloatingBoard v-if="boardShown" style="grid-area: board" />
        <div ref="slot" class="contents"></div>
        <SidePanel v-if="sideShown" floating />
    </div>
    <div v-else class="flex h-screen w-screen flex-col overflow-hidden">
        <div ref="slot" class="contents"></div>
    </div>
    <ShareLinkHost v-if="shareLinkAsk" />
    <SendToHost v-if="sendToAsk" />
    <InstallHost v-if="installAsk || isInstalling" />
    <ConversationSettingsHost v-if="conversationSettingsAsk" />
    <UndoLandedHost v-if="undoLandedAsk" />
</template>
