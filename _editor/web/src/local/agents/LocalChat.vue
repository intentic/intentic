<script setup lang="ts">
import type { Disposable } from "@intentic/extension-api";
import { t } from "@intentic/ui/i18n";
import { computed, onMounted, onUnmounted, provide, watch } from "vue";
import ChatPanel from "../../features/chat/panel/ChatPanel.vue";
import ChatQuickBar from "../../features/chat/panel/ChatQuickBar.vue";
import { readComputerHarnesses } from "../../models/conversations/accounts/computerSignIn";
import { chatFills, chatParked, chatTucked, toggleChatFills, toggleChatTucked } from "../../models/conversations/panel/chatPanelLayout";
import SidePanel from "../../shell/side/SidePanel.vue";
import { registerBuiltin } from "../../workbench/commands/builtinCommands";
import { chatBarSlot, chatSlot } from "../../workbench/window/panelSlots";
import { useFollowComputerRuns } from "./followRuns";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { recordedUntilListed, useFolderPlace } from "../../features/sandbox/gates/switcherPlace";
import { SANDBOX_PITCH } from "../../features/chat/models/computer/sandboxPitch";

/* THE CHAT OF A FOLDER WINDOW, WHERE THIS COMPUTER RUNS AGENTS (2026-11-25): the sandbox shell's own right-hand column
   (shell/side/SidePanel.vue), at the right of every page of the window as it stands at the right of every page of a
   sandbox, the same width, the same edge to drag and the same bookmark to tuck it into, with the same quick bar over the
   page while it is tucked (ChatQuickBar.vue). Mounted by the shell wherever the folder's sidecar runs agents
   (LocalShell.vue). Until 2026-11-25 the chat was the Agents page's own right side, beside a list of its own, and
   nothing about the window read like a sandbox's. _(2026-12-08) It also waited for the reader to turn agents on for this
   computer, on a screen of the Agents page; that step is gone (LocalAgents.vue says why)._

   What a sandbox window mounts above its router for the same column (shell/window/PoppablePanels.vue) is the chat, the
   terminal and the live browser, each able to move into a window of its own; a folder window has the chat alone, and no
   window to move it to. So its move is only between the column and the quick bar, the rule PoppablePanels keeps. */

// Offscreen, not display:none, as PoppablePanels parks its panels: a zero-size box would collapse what the chat measures.
const park = document.createElement(`div`);
park.style.cssText = `position:fixed;left:-20000px;top:0;width:900px;height:700px;overflow:hidden;visibility:hidden`;
document.body.append(park);
onUnmounted(() => park.remove());

// Tucked into its bookmark, the quick bar holds the composer alone over the page; otherwise the column; parked until either
// is published, so the panel is moved, never built again.
const chatTarget = computed(() => (chatParked.value ? chatBarSlot.value : null) ?? chatSlot.value ?? park);
const inBar = computed(() => chatBarSlot.value !== null && chatTarget.value === chatBarSlot.value);

// The chat's "not sandboxed" chip offers this window's way to a sandbox (ChatComputerBadge.vue, sandboxPitch.ts): the
// rail's own Add sandbox, and whether the account has one yet, read as the rail reads its tiles (the app's record of what
// the workspace last listed, until the account's own list has answered).
const place = useFolderPlace();
const { activeSandboxId, sandboxes } = useSandbox();
provide(SANDBOX_PITCH, {
    add: place.addSandbox,
    hasSandboxes: computed(() => (recordedUntilListed() ?? sandboxes.value).length > 0),
});

// The fold, and the chat over the page, by keyboard as by the panel, the sandbox shell's own commands
// (shell/commands/useShellCommands.ts).
let commands: readonly Disposable[] = [];
onMounted(() => {
    commands = [
        registerBuiltin(`chat.toggleTucked`, toggleChatTucked, {
            title: () => (chatTucked.value ? t(`shell.useShellCommands.showChat`) : t(`shell.useShellCommands.tuckChat`)),
        }),
        registerBuiltin(`chat.toggleFills`, toggleChatFills, {
            title: () => (chatFills.value ? t(`shell.useShellCommands.showPageBeside`) : t(`shell.useShellCommands.chatOverPage`)),
        }),
    ];
});
onUnmounted(() => {
    for (const command of commands) {
        command.dispose();
    }
    commands = [];
});

// A turn the sidecar starts by itself (words that waited behind a stopped turn) is followed off the roster, on whichever
// page the chat stands beside.
useFollowComputerRuns();

// Which coding agents this computer has, their sign-ins and their models: read on mount and again when this window
// switches to another folder in place (folderSwitch.ts resets the sandbox scope without remounting the chat).
onMounted(() => void readComputerHarnesses());
watch(activeSandboxId, (id) => {
    if (id !== undefined) {
        void readComputerHarnesses();
    }
});
</script>

<template>
    <!-- The right-hand column, in the shell's `side` area: the chat, its edge and its bookmark. -->
    <SidePanel />
    <!-- The tucked chat's scratch pad, floating in the page's own cell, as in a sandbox's shell. -->
    <ChatQuickBar />
    <Teleport :to="chatTarget">
        <ChatPanel :bar="inBar" style="grid-area: chat" />
    </Teleport>
</template>
