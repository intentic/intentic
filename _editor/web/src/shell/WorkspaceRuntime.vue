<script setup lang="ts">
import { loadChunk, useDevice } from "@intentic/ui";
import { computed, defineAsyncComponent, onMounted, onUnmounted, watch } from "vue";
import { localFace } from "../app/environments/local";
import { useRoute } from "vue-router";
import { pageOf } from "../lib/routes/links";
import { useChat } from "../models/conversations/run/useChat";
import { floatingWindowPanel } from "../workbench/window/floating";
import { onScreen } from "../workbench/window/onScreen";
import { awayFromWindow } from "../workbench/window/inputAway";
import { startBackgroundLoader, stopBackgroundLoader } from "./prefetch/useBackgroundLoader";
import { startDraftingReceipts } from "../features/workspace/changes/commit/draftingReceipts";
import { startQueuedCommits } from "../features/workspace/changes/commit/queuedCommit";
import { startQueuedFixes } from "../features/agents/review/queuedFix";
import { reportAway, reportIdle, reportSessionId, reportView } from "../workbench/presence/usePresence";
import { useSandboxLiveness } from "../features/sandbox/overview/useSandboxLiveness";
import { offerTimezone } from "../features/sandbox/overview/offerTimezone";
import { useSandbox } from "../client/sandbox/useSandbox";
import { startRestartWatch } from "../features/sandbox/live/restartWatch";
import { startHandoverWatch } from "../features/sandbox/placement/handoverWatch";
import { startAutoUpdateWatch } from "../features/sandbox/overview/version/autoUpdateWatch";
import { startBrowserTab } from "./browser-tab/browserTab";
import { startBrowserAgents } from "./browserAgents";
import { windowRole } from "../lib/windows/windowRole";

// The signed-in session's live daemon connection and the panels it feeds, mounted above every route
// (App.vue) rather than inside the workspace shell, so /setup, an invite link, and the desktop handoff
// keep it too. Presence and the background loader ride the same lifetime; floating notices live in App.vue.

// A POPPED-OUT PANEL'S WINDOW RUNS ITS PANEL, NOT A SECOND APP. People keep the chat in a window of its own beside the
// main one, both visible, and this runtime ran in full in each: the background loader warmed the board, the changes,
// every extension's view (the maintenance report among them, the daemon's slowest read) in a window that draws none of
// them, and the restart, update and drafting notices were watched twice for one reader. The main window keeps those;
// a floating one keeps the live connection, presence (its own idle signal), and what its panel draws with (the agents'
// turns for the browsers). Decided by address at load (lib/windows/windowRole.ts): this runtime starts before the floating
// route has mounted and claimed its panel.
const fullWindow = windowRole === `main`;

// THE POPPABLE PANELS ARRIVE ONLY WHERE THEY ARE DRAWN. The chat, terminal and preview panels, xterm with its WebGL
// addon among them (~0.9 MB of JS), were imported with this runtime, so a phone downloaded, parsed and evaluated them at
// every start although its shell never mounts them. A desktop fetches the chunk the moment the runtime renders; a phone
// only if it opens a floating window.
const PoppablePanels = defineAsyncComponent(() => loadChunk(() => import(`./window/PoppablePanels.vue`)));
// Listening for the agent's name (chat/wake), in a desktop-sized main window on a sandbox: the same chunk rule, since a
// phone never listens.
const WakeListener = defineAsyncComponent(() => loadChunk(() => import(`../features/chat/wake/WakeListener.vue`)));
const listensForWake = computed(() => fullWindow && !mobile.value && floatingWindowPanel.value === undefined && localFace() === undefined);

const liveness = useSandboxLiveness();
const route = useRoute();
const { mobile } = useDevice();

// What this tab is looking at, pushed to the daemon so other members see it live: the page, in whichever frame.
watch(
    () => route.name,
    () => {
        const shown = pageOf(route) ?? (route.name === `home` ? `home` : undefined);
        reportView(shown === `extension` ? `ext:${String(route.params[`ext`])}/${String(route.params[`key`])}` : shown);
    },
    { immediate: true },
);
const { active: activeConversation } = useChat();
watch(
    () => activeConversation.value.session.value?.id,
    (sessionId) => reportSessionId(sessionId),
    { immediate: true },
);
// Per window, not per tab (onScreen.ts): a floating chat needs its own idle signal.
watch(onScreen, (looking) => reportIdle(!looking), { immediate: true });
// A window left on screen that nobody has touched for minutes: what lets the sandbox tell the editor left open overnight
// from a person at it, before restarting itself for an update.
watch(awayFromWindow, (away) => reportAway(away), { immediate: true });

// The one fact about the owner that only the browser holds: which clock they are on. Offered as soon as a sandbox is
// attached rather than from the settings screen, because the schedule that gets this wrong is usually created before
// anybody opens settings. Take-if-empty at the daemon, so a second window or a second member changes nothing.
// Each sandbox as it becomes reachable, not once at load: a sandbox created or switched to later in the session, or
// one still booting when the editor opened, would otherwise never hear it.
const { activeSandboxId, reachable } = useSandbox();
watch(
    () => [activeSandboxId.value, reachable.value] as const,
    ([sandboxId, up]) => {
        if (fullWindow && up) {
            void offerTimezone(sandboxId ?? ``);
        }
    },
    { immediate: true },
);

// One long-lived stream keeps `reachable` live for the session, detecting a killed sandbox from anywhere.
onMounted(() => liveness.start());
onUnmounted(() => liveness.stop());

// Same lifetime as liveness: reads ahead for screens not yet open, so it can't be tied to any one of them. Only where
// those screens can open: a floating window's links all go to the main window.
if (fullWindow) {
    onMounted(() => startBackgroundLoader());
    onUnmounted(() => stopBackgroundLoader());
}

if (fullWindow) {
    // Reports a landing's commit message being drafted; the walk-away happens off the Changes panel itself.
    startDraftingReceipts();
    // A Commit queued on its message goes when the message lands, wherever the reader has gone since the press.
    startQueuedCommits();
    // So does a conflict fix pressed mid-turn, once that turn ends; and the review's "Fixing…" comes down with the turn
    // the fix started, wherever the reader has gone since the press.
    startQueuedFixes();

    // Follows the runs that end in this sandbox being replaced, for the same reason: the restart reaches the reader
    // wherever they are, so what explains it cannot live on the card that started it.
    startRestartWatch();

    // A move of this sandbox to another computer goes quiet at its handover and comes back on the other one (or on the
    // old one, if it failed): followed from here, since the page that pressed it is gone while the gate draws the move.
    startHandoverWatch();

    // A sandbox updating itself at a quiet moment counts down where the reader is, so they can stop it, and the silence
    // of its restart is named as one, like a restart they asked for.
    startAutoUpdateWatch();

    // The browser tab tells what needs the reader, what finished while they were away and whether work is under way, in
    // its title, its icon and (when they asked for it) a sound. Same lifetime: it is about the session, not a screen. A
    // floating window names itself (FloatingSection.vue).
    startBrowserTab();
}

// The browser view tells an agent at work in its window from one that is done by the agent's own turn, which the board
// knows and the view can't import; handed across here.
startBrowserAgents();
</script>

<template>
<!-- Mobile docks neither panel normally — chat is its own route, the terminal its own tab — but a floating window is always the exception. -->
    <!-- Not in a computer's screen's own window, which draws none of the three (ScreenWindow.vue). -->
    <PoppablePanels v-if="windowRole !== `screen` && (!mobile || floatingWindowPanel !== undefined)" />
    <WakeListener v-if="listensForWake" />
</template>
