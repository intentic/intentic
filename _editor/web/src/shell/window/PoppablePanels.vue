<script setup lang="ts">
import { sandboxBeside } from "../../models/home/masterRail";
import { showsHomeChat } from "../../lib/routes/home";
import { isPage } from "../../lib/routes/links";
import { homeTalking } from "../../models/home/homeChat";
import { computed, defineAsyncComponent, onUnmounted } from "vue";
import { useRouter } from "vue-router";
import { useChatFloating } from "../../models/conversations/panel/chatFloating";
import { chatParked } from "../../models/conversations/panel/chatPanelLayout";
import { globalTerminalSource, useTerminalPanel } from "../../models/terminal/useTerminalPanel";
import { useTerminalFloating } from "../../features/terminal/terminalFloating";
import { BROWSERS_SIDE_VIEW, browsersFront, browsersOpened } from "../../workbench/browsers/browsersSurface";
import { browsersPath } from "../../workbench/browsers/browsersPaths";
import { useBrowsersFloating } from "../../workbench/browsers/browsersFloating";
import ChatPanel from "../../features/chat/panel/ChatPanel.vue";
import { panelEpoch } from "../../features/chat/panel/panelFocusWatch";
import { loadChunk } from "@intentic/ui/chunk";
import { Button, Icon } from "@intentic/ui";
import AccessGate from "../../components/access/AccessGate.vue";
import AccessNote from "../../components/access/AccessNote.vue";
import ViewBoundary from "../../components/crash/ViewBoundary.vue";
import { useHeldTerminal } from "../../components/heldPlace";
import { t } from "@intentic/ui/i18n";
import { browsersSlot, chatBarSlot, chatSlot, chatFullSlot, sideBrowsersSlot, terminalSlot } from "../../workbench/window/panelSlots";
import { tabsOfView } from "../../workbench/side/sideTabs";

// The terminal and the live browser arrive the first time each is opened, not with this chunk: every desktop window
// held xterm (half a megabyte of script) and the live browser in memory, opened or not (2026-11-21).
const TerminalPanel = defineAsyncComponent(() => loadChunk(() => import(`../../features/terminal/TerminalPanel.vue`)));
const LiveBrowser = defineAsyncComponent(() => loadChunk(() => import(`../browsers/LiveBrowser.vue`)));

// The three poppable panels (chat, terminal, browsers), mounted once per window, above the router. Each is
// teleported to wherever it belongs (its section, the side panel, a floating window's slot, or a parking stage) — a
// move, never a rebuild. Which window draws which is one read of `shows`: this window is the panel's floating window, or
// nobody is.

const chat = useChatFloating();
const terminalFloat = useTerminalFloating();
const terminal = useTerminalPanel();
const browsers = useBrowsersFloating();
// A terminal is a maintainer's: below one it never connects (its socket would only be refused), and its own window says
// so where the panel would be. Docked, the panel stays shut: none of its doors are offered below a maintainer. One an
// organisation took from a maintainer says so in the panel's place, since it may have been open there a moment ago.
const terminalHeld = useHeldTerminal();
const terminalShut = computed(() => (terminal.open.value && terminalFloat.shows.value ? terminalHeld.refused.value : undefined));
const router = useRouter();

// Offscreen, not display:none: a zero-size box would zero the terminal's PTY grid and scroll anchor.
const park = document.createElement(`div`);
park.style.cssText = `position:fixed;left:-20000px;top:0;width:900px;height:700px;overflow:hidden;visibility:hidden`;
document.body.append(park);
onUnmounted(() => park.remove());

// Whole-surface slot first; tucked into its strip, the quick bar (ChatQuickBar.vue), which holds the composer alone over
// the page; then the side panel's column, then the parking stage. The side panel draws its own edge and seam around the
// chat, as it does around everything it holds.
const chatTarget = computed(() => chatFullSlot.value ?? (chatParked.value ? chatBarSlot.value : null) ?? chatSlot.value ?? park);
// Read off where it actually went, like every other presentation question here: the bar takes the composer alone.
const inBar = computed(() => chatBarSlot.value !== null && chatTarget.value === chatBarSlot.value);
// A conversation the master view shows whole is lent its page (features/home/HomeChatSlot.vue), and drawn here whether or
// not the shell's own chat is popped out into a window of its own.
const homeChat = computed(() => showsHomeChat(router.currentRoute.value) && chatFullSlot.value !== null && homeTalking.value !== undefined);
const terminalTarget = computed(() => terminalSlot.value ?? park);
// Its section, then its tab in the side panel, then parked, where a live app keeps its own state and the streams pause.
const browsersTarget = computed(() => browsersSlot.value ?? sideBrowsersSlot.value ?? park);
const browsersParked = computed(() => browsersTarget.value === park);
// In the side panel, each of its tabs is a side tab, so the view draws no strip of its own there (SideBrowsers.vue).
const browsersBeside = computed(() => sideBrowsersSlot.value !== null && browsersTarget.value === sideBrowsersSlot.value);

// Only a dock lands a panel visible on its route home; one whose window merely went away returns without moving the reader.
// The view with a tab in the side panel comes back to it, beside wherever the reader is.
browsers.onDocked(() => {
    if (browsersOpened.value && !isPage(router.currentRoute.value, `browsers`) && tabsOfView(BROWSERS_SIDE_VIEW).length === 0) {
        void router.push(browsersPath(browsersFront.value));
    }
});
</script>

<template>
    <!-- Grid area and border live on the panel, not the slot: the slot is `display: contents` and generates no box. -->
    <Teleport :to="chatTarget">
        <!-- In the master view, the chat it shows: the same panel a popped-out window draws, without the tab row (HomeChatSlot.vue).
             Around a page of a sandbox (sandboxBeside), the sandbox's own chat, the rail folded or unrolled. -->
        <ViewBoundary v-if="homeChat" over style="grid-area: chat">
            <ChatPanel :tabs="false" :only="homeTalking" style="grid-area: chat" />
        </ViewBoundary>
        <!-- Keyed by its build, which the focus check bumps to build a panel again that stopped following the focus (panelFocusWatch.ts). -->
        <ViewBoundary v-else-if="chat.shows.value && sandboxBeside" over style="grid-area: chat">
            <ChatPanel :key="`chat-${panelEpoch}`" :bar="inBar" style="grid-area: chat" />
        </ViewBoundary>
    </Teleport>
    <Teleport :to="terminalTarget">
        <div
            v-if="terminalShut !== undefined && terminalFloat.floats.value"
            class="flex h-full min-h-0 flex-col"
        >
            <AccessGate :reason="terminalShut" :place="t(`shared.terminal`)" size="panel" />
        </div>
        <div v-else-if="terminalShut?.kind === `org` && terminal.shown.value" class="flex items-center justify-between gap-3 border-t border-line px-4 py-2">
            <AccessNote :reason="terminalShut" :place="t(`shared.terminal`)" />
            <Button tier="quiet" size="small" :aria-label="t(`ui.action.close`)" @click="terminal.setOpen(false)"><template #icon><Icon name="times" /></template></Button>
        </div>
        <ViewBoundary v-else-if="terminal.open.value && terminalFloat.shows.value && terminalHeld.open.value">
            <TerminalPanel
                :source="globalTerminalSource"
                storage-key="sandbox"
                :initial="terminal.requested.value"
                :surfaced="terminal.surfaced.value"
                :resizable="!terminalFloat.floats.value"
                @close="terminal.setOpen(false)"
            />
        </ViewBoundary>
    </Teleport>
    <!-- Mounts once opened, then stays; parked, a framed app keeps its state between looks and the live pictures pause. -->
    <Teleport :to="browsersTarget">
        <ViewBoundary v-if="browsersOpened && browsers.shows.value"><LiveBrowser :parked="browsersParked" :beside="browsersBeside" /></ViewBoundary>
    </Teleport>
</template>
