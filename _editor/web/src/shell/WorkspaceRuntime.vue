<script setup lang="ts">
import { loadChunk, useDevice } from "@intentic/ui";
import { computed, defineAsyncComponent, onMounted, onUnmounted, watch } from "vue";
import { localFace } from "../app/environments/local";
import { useRoute } from "vue-router";
import { showsHomeChat } from "../lib/routes/home";
import { pageOf } from "../lib/routes/links";
import { useChat } from "../models/conversations/run/useChat";
import { floatingWindowPanel } from "../workbench/window/floating";
import { onScreen } from "../workbench/window/onScreen";
import { awayFromWindow } from "../workbench/window/inputAway";
import { reportAway, reportIdle, reportSessionId, reportView } from "../workbench/presence/usePresence";
import { useSandboxLiveness } from "../features/sandbox/overview/useSandboxLiveness";
import { offerTimezone } from "../features/sandbox/overview/offerTimezone";
import { writeHeldPosture } from "../models/sandbox/guardrails/heldPosture";
import { readConversationAnswersFrom } from "../models/sandbox/guardrails/exceptions";
import { fleet } from "../models/fleet/useAgents-fleet";
import { agentDisplayTitle } from "../models/agent-status/agentStatus-meta";
import { useSandbox } from "../client/sandbox/useSandbox";
import { windowRole } from "../lib/windows/windowRole";

// The signed-in session's live daemon connection and the panels it feeds, mounted above every route
// (App.vue) rather than inside the workspace shell, so /setup, an invite link, and the desktop handoff
// keep it too. Presence rides the same lifetime; floating notices live in App.vue. The session's runners (the background
// loader, the queued commit, the restart and update watches, the browser tab) are not started here: each is declared
// with its lifetime in editorRunners.ts, and the registry starts and stops it (workbench/runtime/runners.ts).

// A POPPED-OUT PANEL'S WINDOW RUNS ITS PANEL, NOT A SECOND APP. People keep the chat in a window of its own beside the
// main one, both visible, and this runtime ran in full in each: the background loader warmed the board, the changes,
// every extension's view (the daemon's slowest reads among them) in a window that draws none of
// them, and the restart, update and drafting notices were watched twice for one reader. The main window keeps those
// (the registry runs `session` runners there alone); a floating one keeps the live connection and presence (its own idle
// signal). Decided by address at load (lib/windows/windowRole.ts): this runtime starts before the floating route has
// mounted and claimed its panel.
const fullWindow = windowRole === `main`;

// THE POPPABLE PANELS ARRIVE ONLY WHERE THEY ARE DRAWN. The chat, terminal and preview panels, xterm with its WebGL
// addon among them (~0.9 MB of JS), were imported with this runtime, so a phone downloaded, parsed and evaluated them at
// every start although its shell never mounts them. A desktop fetches the chunk the moment the runtime renders; a phone
// only if it opens a floating window.
const PoppablePanels = defineAsyncComponent(() => loadChunk(() => import(`./window/PoppablePanels.vue`)));
// Listening for the agent's name (chat/wake), in a desktop-sized main window on a sandbox, and on a phone while it shows
// Home, whose one text area listens (features/home/room/HomeEar.vue): the same chunk rule elsewhere on a phone.
const WakeListener = defineAsyncComponent(() => loadChunk(() => import(`../features/chat/wake/WakeListener.vue`)));
// Calls that ring, and the one this window is in (features/calls/). In a main window: each floating one would ring too.
const CallHost = defineAsyncComponent(() => loadChunk(() => import(`../features/calls/CallHost.vue`)));
const route = useRoute();
const listensForWake = computed(
    () => fullWindow && (!mobile.value || showsHomeChat(route)) && floatingWindowPanel.value === undefined && localFace() === undefined,
);

const liveness = useSandboxLiveness();
const { mobile } = useDevice();

// What this tab is looking at, pushed to the daemon so other members see it live: the page, in whichever frame.
watch(
    () => route.name,
    () => {
        const shown = showsHomeChat(route) ? `home` : pageOf(route);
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
            // How careful a sandbox made here should be, asked as it was made and held until it first answers.
            if (sandboxId !== undefined) {
                void writeHeldPosture(sandboxId);
            }
        }
    },
    { immediate: true },
);

// The posture's exceptions (Guardrails, the Overview's count) include each conversation that answers whether it goes
// ahead without asking on its own; the fleet is the shell's to hand over, so those rows need not load it. This
// sandbox's own conversations only (another box's carry its id), archived ones aside, since their answer acts no more.
readConversationAnswersFrom(() =>
    fleet.value.flatMap((agent) =>
        agent.proceedWithoutAsking === undefined || agent.archivedAt !== undefined || agent.sandboxId !== undefined
            ? []
            : [{ id: agent.id, title: agentDisplayTitle(agent), proceed: agent.proceedWithoutAsking }],
    ),
);

// One long-lived stream keeps `reachable` live for the session, detecting a killed sandbox from anywhere.
onMounted(() => liveness.start());
onUnmounted(() => liveness.stop());
</script>

<template>
<!-- Mobile docks neither panel normally — chat is its own route, the terminal its own tab — but a floating window is always the exception. -->
    <!-- Not in a computer's screen's own window, which draws none of the three (ScreenWindow.vue). -->
    <PoppablePanels v-if="windowRole !== `screen` && (!mobile || floatingWindowPanel !== undefined)" />
    <WakeListener v-if="listensForWake" />
    <CallHost v-if="fullWindow && floatingWindowPanel === undefined" />
</template>
