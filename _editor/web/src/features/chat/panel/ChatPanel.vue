<script setup lang="ts">
import { afterResize, Button, Icon, useDevice, ui } from "@intentic/ui";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { CAPACITY_RAIL_PX, railFitsBeside } from "./capacity/railWidth";
import { useCapacityRail } from "./capacity/capacityMemory";
import { provideRailCarries } from "./capacity/railCarries";
import { useRailRoom } from "./capacity/railRoom";
import { chatRun, closeRun, modeForSessions, type RunSession, runOnFocus, runToFollow, showingRunGraph, showRun } from "../../../models/conversations/run/chatRun";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { traceFocus } from "../../../models/conversations/run/focusTrace";
import { openRunSessions } from "../../../models/fleet/openRun";
import { chatRailDrawn, chatShownWidth, chatWide } from "../../../models/conversations/panel/chatPanelLayout";
import { shownSideTabs } from "../../../workbench/side/sideViews";
import { computerAgents } from "../../../client/sandbox/useDaemonRoutes";
import { useChat } from "../../../models/conversations/run/useChat";
import { useChatFloating } from "../../../models/conversations/panel/chatFloating";
import { useWorkflowRuns } from "../../../models/fleet/useWorkflowRuns";
import { MIN_PANE_PX, useLayout } from "../../../workbench/window/useLayout";
import { toAppPx, toScreenPx, uiLength } from "../../../workbench/window/uiScale";
import ChatPane from "./ChatPane.vue";
import { livePanel } from "./panelFocusWatch";
import { provideBarLine } from "./line/barLine";
import { useOffscreenPanes } from "./offscreen/offscreenPanes";
import ChatSubagentPane from "./subagent/ChatSubagentPane.vue";
import SealGate from "./seal/SealGate.vue";
import { isSealed } from "../../../models/agent-status/sealView";
import { useAgents } from "../../../models/fleet/useAgents";
import { keepSubagentWhileShown, subagentOnScreen } from "../../../models/conversations/panel/subagentView";
import ChatSideRail from "./ChatSideRail.vue";
import ChatRunGraph from "../transcript/ChatRunGraph.vue";
import ChatTabs from "../tabs/ChatTabs.vue";
import ChatTabsMobile from "../tabs/ChatTabsMobile.vue";
import { useT } from "@intentic/ui/i18n";

// The shared assistant: the frame around one or more chats (each conversation is a ChatPane). Owns what belongs
// to the panel, not any one chat: the switcher bar and the pop-out-window button. Docked, it lives in the side panel,
// which owns the column's width and its resize seam (shell/side). All state lives in the useChat singleton, so a
// transcript persists across workspace areas; wide enough, its panes stand side by side.

// `tabs: false` draws no header of its own, for the one caller (mobile agent route) whose surface already has
// one — everything that bar offered is a tap away on the same form factor. A prop, not a `mobile` check, since
// docked/floating panels need their own strip regardless of device.
// `bar` is the quick bar's presentation (ChatQuickBar): the focused chat's composer and nothing else, floating over the
// page while the chat is tucked away. It implies no header and no transcript: the bar is a scratch pad, and the chat
// out of its bookmark is where the turns are read.
// `only` draws that one conversation and nothing else, whatever the shell's own chat holds or focuses: the master view's
// one chat with a sandbox (models/home/homeChat.ts), which is not among the shell's tabs at all.
const { tabs = true, bar = false, only } = defineProps<{ tabs?: boolean; bar?: boolean; only?: Conversation | undefined }>();

const t = useT();

const { active, activeId, conversations, panes, setActive, closePane, closeTabs, openConversation, tabReveal } = useChat();
const layout = useLayout();
const { here: floating, fit } = useChatFloating();
const { mobile } = useDevice();

// The panel's own element; its width decides whether the capacity rail fits.
const root = ref<HTMLElement>();
// This panel's id on its root, live until it unmounts: what tells it from markup a panel left behind (panelFocusWatch.ts).
const panelMark = livePanel();
onBeforeUnmount(panelMark.release);

// How narrow a chat may shrink (useLayout's MIN_PANE_PX), imported rather than restated since the docked column
// shares the same floor. Written as a custom property in app pixels, not rem, so it can't drift from the column's
// own stored width.
const minPaneLength = uiLength(MIN_PANE_PX);
// What the panel lies on. The bar is one composer floating over someone else's page, so it paints nothing: the box
// draws its own edge, and it does not clip, so the `@` and `/` lists can stand above a composer with no room over it.
const ground = computed(() => (bar ? `` : `ground-card h-full overflow-hidden bg-card`));
// Which chats are on screen: the store holds the pane set, but a window only draws as many as fit at their floor.
// A docked panel now shows a split too, once wide enough (all the room the rail leaves while it covers the page) — the
// set survives docking, so popping back out restores the split.
const dockedRoom = (count: number): number => count * MIN_PANE_PX;
const paneIds = computed(() => {
    // The bar is one composer; a split there would be two boxes with no transcripts to tell them apart.
    if (mobile.value || bar) {
        return [activeId.value];
    }
    return chatWide.value || chatShownWidth.value >= dockedRoom(panes.value.length) ? panes.value : [activeId.value];
});
// Conversations behind the shown ids, in column order; an id naming no open chat is dropped, not backfilled with
// the focused chat (which drew it twice, in two columns keyed the same, corrupting Vue's diff). The floor
// (`active`) is reached only when nothing at all resolves.
const shown = computed<Conversation[]>(() => {
    if (only !== undefined) {
        return [only];
    }
    const held = paneIds.value.flatMap((id) => {
        const conversation = conversations.value.find((candidate) => candidate.conversationId === id);
        return conversation === undefined ? [] : [conversation];
    });
    return held.length > 0 ? held : [active.value];
});
// A split is what's drawn, not asked for: a claimed-but-unfilled column mustn't hide the single-pane close.
const split = computed(() => shown.value.length > 1);

// The column a subagent is shown in, by its parent (subagentView.ts): the strip has no room to step into one. The view
// lasts only while that parent's column is drawn.
const subagentIn = (conversation: Conversation): string | undefined =>
    !bar && subagentOnScreen.value?.parentId === conversation.conversationId ? subagentOnScreen.value.id : undefined;
// The board's card for a conversation sealed from this reader (schemas/seal.ts), whose gate is drawn instead of its chat.
// The quick bar has no room for a gate, and a composer there would only be refused: it draws nothing.
const { agentById } = useAgents();
const sealedCard = (conversation: Conversation) => {
    const card = agentById(conversation.conversationId);
    return isSealed(card) ? card : undefined;
};
watch(
    () => shown.value.map((conversation) => conversation.conversationId),
    (drawn) => keepSubagentWhileShown(drawn),
);

// Which subscriptions still have room, in the width panes can't use (rule: railWidth.ts railFitsBeside),
// including a docked column the reader has widened far enough.
// Measured off the panel's real width, watched; zero until measured so it can't flash on before the first read.
const panelWidth = ref(0);
let panelObserver: ResizeObserver | undefined;
// The width is written on the next frame, in whole pixels, not inside the observer's callback: the rail it decides on
// lays the panel out anew, which inside the observers' turn made the browser lay the page out again under every
// observer still to run and abandon the rest of the frame's notifications.
let widthFrame = 0;
const stopMeasuring = (): void => {
    panelObserver?.disconnect();
    panelObserver = undefined;
    if (widthFrame !== 0) {
        cancelAnimationFrame(widthFrame);
        widthFrame = 0;
    }
};
watch(
    root,
    (el) => {
        stopMeasuring();
        // A component-test DOM has no ResizeObserver, so nothing measures and the rail stays off, as those tests want.
        if (el === undefined || typeof ResizeObserver === `undefined`) {
            return;
        }
        let seen = 0;
        panelObserver = new ResizeObserver(([entry]) => {
            seen = Math.round(toAppPx(entry?.contentRect.width ?? 0));
            if (widthFrame === 0) {
                widthFrame = requestAnimationFrame(() => {
                    widthFrame = 0;
                    panelWidth.value = seen;
                });
            }
        });
        panelObserver.observe(el);
    },
    { immediate: true },
);
onBeforeUnmount(stopMeasuring);
// THE RAIL COMES AND GOES WHEN THE HAND RESTS. Its width is decided off the panel's, but while a resize handle is dragged
// that decision holds until the pointer rests or lets go (resizeGesture.ts), as the board beside it holds its own fold:
// the rail and Usage left change homes once, where the reader stopped, rather than at whatever pixel the drag passed,
// and back again if the hand wavers over it.
const railWidth = ref(0);
const settleRailWidth = (): void => {
    railWidth.value = panelWidth.value;
};
let railWaits = (): void => {};
watch(panelWidth, () => {
    railWaits = afterResize(settleRailWidth);
});
onBeforeUnmount(() => railWaits());

// Without tabs, reserve matching space on the left so the right rail cannot shift the chat off the panel's centre.
// Only reserved with something in it (hasCapacity), or the panel would hold 240px of padding for a rail rendering nothing; mid-load counts as
// non-empty only where the rail last had figures (capacityMemory.ts), so the transcript doesn't reflow when they land
// and a sandbox with nothing connected never draws skeletons for figures that aren't coming. Keyed on capacity alone, never on the chat's checklist,
// so picking up a first task can't reflow the panel mid-turn. The tabs sit above the pane, so they take no width;
// without tabs, the balancing space takes a rail's width on the left.
const capacityRail = useCapacityRail();
const showsRail = computed(
    () =>
        !bar &&
        !mobile.value &&
        // An agent on this computer spends the reader's own harness's allowance, which no sandbox meters (local/agents/).
        !computerAgents.value &&
        // The window's side panel stands where the rail would, while it holds anything (FloatingSection.vue).
        (!floating.value || shownSideTabs.value.length === 0) &&
        capacityRail.value &&
        railFitsBeside(railWidth.value, tabs ? 0 : CAPACITY_RAIL_PX, shown.value.length),
);
// Told to the page beside the chat: the Agents board holds Usage left under itself only while this rail is not drawn.
// The home conversation's panel (`only`) stands on Home's own page, beside no board.
watch(
    showsRail,
    (drawn) => {
        if (only === undefined) {
            chatRailDrawn.value = drawn;
        }
    },
    { immediate: true },
);
onBeforeUnmount(() => {
    if (only === undefined) {
        chatRailDrawn.value = false;
    }
});
// Beside one chat, the rail's marked row is that chat's allowance, so its composer chip gives the figure to the rail.
provideRailCarries(() => showsRail.value && !split.value);

// Past the floor the row scrolls, so the focused pane scrolls back into view (a no-op if already visible).
const paneRow = ref<HTMLElement>();
// A split's columns scrolled out of the row by more than one floor, never worked in, are drawn empty (offscreen/offscreenPanes.ts).
// A column showing a subagent or a seal's gate is left alone.
const withheld = useOffscreenPanes({
    row: paneRow,
    columns: () =>
        split.value && !bar
            ? shown.value.flatMap((conversation) =>
                  sealedCard(conversation) === undefined && subagentIn(conversation) === undefined ? [conversation.conversationId] : [],
              )
            : [],
    focused: () => (only === undefined ? activeId.value : only.conversationId),
    margin: () => toScreenPx(MIN_PANE_PX),
});
watch([() => activeId.value, shown], () => {
    void nextTick(() => {
        paneRow.value?.querySelector(`.chat-pane-on`)?.scrollIntoView({ block: `nearest`, inline: `nearest` });
    });
});

// A workflow run opened from the fleet board takes over the pane area (its sessions in the columns, one press
// back to the diagram); only on a wide, desktop surface, since a run's point is several sessions at once and a
// docked column holds one. The run is looked up, not held, so the graph tracks the polled ledger.
const { runs } = useWorkflowRuns();
// The run `chatRun` names; gating the exit on `shownRun` (docked has none) latched it forever.
const trackedRun = computed(() => runs.value.find((run) => run.runId === chatRun.value?.runId));
// Where the diagram can be drawn — the whole pane area, a trade only a window has room for.
const shownRun = computed(() => (chatWide.value && !mobile.value ? trackedRun.value : undefined));
// When the diagram is on screen: asked for outright (`graph`) it always is; following a run, it is only while
// there's nothing to follow yet (before the first session, or after the run ends), stepping aside the moment a
// session exists.
const showingGraph = computed(() => showingRunGraph(shownRun.value, chatRun.value, paneIds.value));

// One chat's transcript under the panel's own bar shares its line with it (line/barLine.ts): the bar lies over the turns, and the
// first message, then the one being answered, stands on it. A split's bar tops two transcripts, and a run's strip, a gate or a subagent's own head
// stands between the bar and the turns, so there it stays a row of its own.
const line = provideBarLine(() => {
    const [first] = shown.value;
    return (
        tabs &&
        !bar &&
        !mobile.value &&
        !split.value &&
        trackedRun.value === undefined &&
        first !== undefined &&
        sealedCard(first) === undefined &&
        subagentIn(first) === undefined
    );
});
// The panes' reading column slides aside for the rail, and back (railRoom.ts), and the line is read off where it went.
useRailRoom(root, () => showsRail.value, line.moved);

// The chat this panel draws as its focused one, stamped on its root for the check that tells a panel which stopped
// following the focus from one that follows it (panelFocusWatch.ts): the focused chat when it has a column, else the
// column drawn first, which is the floor `active` falls to. The run's diagram draws no chat at all, and claims none.
const drawnFocus = computed(() => {
    if (showingGraph.value && shownRun.value !== undefined && !bar) {
        return activeId.value;
    }
    return (shown.value.find((conversation) => conversation.conversationId === activeId.value) ?? shown.value[0])?.conversationId;
});

// The way out of the diagram; a watch here, not a rule in `setActive`, since useChat owns tabs/panes but not
// which workflow a chat came from (rule: runOnFocus). Runs on every focus gesture, including reclicking the same
// chat (tabReveal), and on `trackedRun`, including when the ledger has no reading for it.
watch([activeId, tabReveal], () => {
    const held = chatRun.value;
    if (held === undefined) {
        return;
    }
    const next = runOnFocus(trackedRun.value, activeId.value, held.mode);
    // Written only when it moved: runOnFocus returns a fresh object even for "still inside", not only on exit.
    if (next?.runId !== held.runId || next.mode !== held.mode) {
        chatRun.value = next;
    }
});

// Room for the band that just opened: a docked column asks for the width its own floor needs (mirroring a
// floating window's `fit`), clamped short of the viewport and left for the reader to drag.
const makeRoomFor = (count: number): void => {
    if (chatWide.value || mobile.value || chatShownWidth.value >= dockedRoom(count)) {
        return;
    }
    layout.setChatWidth(dockedRoom(count));
};

// The panel following the run: fires the instant it exists (the ledger has the first band's sessions before this
// runs) and again each time a band settles. Runs docked as well as floating, off the stored pane set; gated on
// `live` mode, since `graph`/`pinned` mean the reader has chosen where to be.
watch(
    [trackedRun, () => chatRun.value?.mode],
    () => {
        const run = trackedRun.value;
        if (run === undefined || chatRun.value?.mode !== `live`) {
            return;
        }
        const following = runToFollow(run, panes.value);
        if (following !== undefined) {
            openRunSessions(following);
            makeRoomFor(following.length);
        }
    },
    { immediate: true },
);

// A column of the diagram, onto a column of the panel — the graph's one gesture. Stays on the diagram when
// nothing opens. The landing mode is read off the column (modeForSessions): a live band means keep following, a
// finished one means stand still.
const openRunColumn = (sessions: readonly RunSession[]): void => {
    const run = shownRun.value;
    if (run !== undefined && openRunSessions(sessions)) {
        showRun(
            run.runId,
            modeForSessions(
                run,
                sessions.map((session) => session.conversationId),
            ),
        );
    }
};

// A pane with no room is invisible, so adding one widens the window, or docked, the chat's column.
watch(
    () => panes.value.length,
    (count, before) => {
        if (count > before) {
            fit(count * MIN_PANE_PX);
            makeRoomFor(count);
        }
    },
);

// The other end of the focus trace (focusTrace.ts): which chat this panel actually put on screen, and in which
// kind of window — so a mismatch between the board and a floating chat is answerable without guessing which moved.
watch(
    [() => active.value.conversationId, floating],
    ([id, inOwnWindow]) => {
        traceFocus(`render`, { id, window: inOwnWindow ? `floating` : `docked` });
    },
    { flush: `post`, immediate: true },
);

</script>

<template>
    <!-- A column: the bar on top, the panes below. -->
    <!-- Wide is one form wherever it stands (a popped-out window or Home's page): `chat-panel-wide` is what chat.css keys
         the transcript's larger reading size on, so the two never drift apart. -->
    <!-- `--capacity-rail` reserves the out-of-flow rail width without widening the transcript. -->
    <!-- `--window-band` is how much of the top the panes and the side rail keep clear when this panel holds the corner
         without a tab row (workbench/window/controlsReserve.ts). -->
    <div
        ref="root"
        class="chat-panel relative flex min-h-0 flex-col"
        :class="[ground, { 'chat-panel-wide': chatWide && !bar }]"
        :style="{
            '--capacity-rail': showsRail ? uiLength(CAPACITY_RAIL_PX) : `0px`,
            '--capacity-balance': tabs ? `0px` : `var(--capacity-rail)`,
            '--line-inset': line.place.value && `${line.place.value.inset}px`,
            '--line-end': line.place.value && `${line.place.value.end}px`,
            '--line-first': line.place.value && `${line.place.value.first}px`,
            '--line-held': line.place.value && `${line.place.value.held}px`,
        }"
        :data-chat-line="line.place.value?.room"
        :data-line-opens="line.place.value?.opens ? `` : undefined"
        :data-chat-panel="panelMark.id"
        :data-chat-focus="only === undefined ? drawnFocus : undefined"
        data-window-band
        data-area="chat"
    >
        <template v-if="tabs && !bar">
            <ChatTabsMobile v-if="mobile" @select="setActive" @close="closeTabs" @open="openConversation" />
            <ChatTabs v-else @select="setActive" @close="closeTabs" @open="openConversation" />
        </template>

        <div class="chat-body relative flex min-h-0 min-w-0 flex-1 flex-col pt-(--window-band)">
            <!-- The run bar: drawn wherever a run drives the panes, not only where its diagram can show: docked, following a run
                 moved the panes silently, with no name for the cause and no way to stop it. -->
            <div v-if="trackedRun && !bar" class="flex shrink-0 items-center gap-2 border-b border-line px-2 py-1">
                <Button
                    v-if="shownRun && !showingGraph"
                    size="small"
                    tier="quiet"
                    class="shrink-0"
                    v-tooltip.bottom="t(`chat.chatPanel.runDiagram`)"
                    :aria-label="t(`chat.chatPanel.backToRunsDiagram`)"
                    @click="showRun(shownRun.runId, `graph`)"
                >
                    <Icon name="arrow-left" class="text-2xs" />
                </Button>
                <Icon v-else name="sitemap" class="shrink-0 text-2xs text-link" />
                <span class="min-w-0 flex-1 truncate text-2xs font-medium text-content">{{ trackedRun.workflow.name }}</span>
                <span class="shrink-0 text-2xs text-subtle"
                    >{{ trackedRun.steps.filter((step) => step.state === `done`).length }}/{{ trackedRun.steps.length }}</span
                >
                <button
                    type="button"
                    :class="ui.iconButton()"
                    v-tooltip.bottom="{ title: t(`chat.chatPanel.leaveRun`), note: t(`chat.chatPanel.chatsStayOpen`) }"
                    :aria-label="t(`chat.chatPanel.leaveRun`)"
                    @click="closeRun()"
                >
                    <Icon name="times" class="text-2xs" />
                </button>
            </div>

            <!-- The diagram takes the whole pane area — it's the map of those columns, so showing both answers one question twice. -->
            <ChatRunGraph v-if="showingGraph && shownRun && !bar" :run="shownRun" class="min-h-0 flex-1" @open="openRunColumn" />

            <!-- The panes share the room equally (mirroring the terminal panel's split cells) until the floor, then scroll sideways instead of crushing. -->
            <!-- One pane in the panel has nothing to scroll to either: it takes the row's width (the floor is a split's), and
                 the row clips rather than scrolls. A scroll box there turned the touch-target hit areas of the controls at its
                 edges (utilities.css, 44px overlays under a coarse pointer) into a few pixels of overflow, and a phone drew
                 both scrollbars around the whole chat. A split scrolls sideways only: nothing in a column overflows downward. -->
            <div
                v-else
                ref="paneRow"
                class="chat-panes flex min-h-0 min-w-0 flex-1"
                :class="bar ? 'overflow-visible' : split ? 'overflow-x-auto overflow-y-hidden' : 'overflow-clip'"
                :style="{ '--min-pane': split ? minPaneLength : `0px` }"
            >
                <!-- A pane's own × only appears in a split: with one column, closing it is the panel's job, not a control living inside the pane. -->
                <template v-for="conversation in shown" :key="conversation.conversationId">
                    <!-- A private conversation the reader cannot read: its gate stands in the chat's place, and no transcript is asked for. -->
                    <SealGate v-if="sealedCard(conversation) !== undefined && !bar" :conversation-id="conversation.conversationId" />
                    <!-- Kept mounted while a subagent is shown over it, so stepping back finds the parent where it was left. -->
                    <ChatPane
                        v-else-if="sealedCard(conversation) === undefined && !withheld.has(conversation.conversationId)"
                        v-show="subagentIn(conversation) === undefined"
                        :data-pane-id="conversation.conversationId"
                        :conversation="conversation"
                        :focused="only !== undefined || conversation.conversationId === activeId"
                        :closable="split"
                        :strip="bar"
                        @focus="only === undefined && setActive(conversation.conversationId)"
                        @close="closePane(conversation.conversationId)"
                    />
                    <!-- The same column, empty, while it stands scrolled out of the row. -->
                    <div
                        v-else-if="sealedCard(conversation) === undefined"
                        class="chat-pane relative flex min-h-0 min-w-0 flex-1 flex-col"
                        :data-pane-id="conversation.conversationId"
                        aria-hidden="true"
                    ></div>
                    <!-- A subagent its runtime ran in-process, stepped into from its parent's column; keyed by the subagent, so another one is a fresh read.
                         After the parent's pane, so the row's last drawn pane is the one the capacity rail pads (chat.css). -->
                    <ChatSubagentPane
                        v-if="subagentIn(conversation) !== undefined"
                        :key="subagentIn(conversation)"
                        :parent="conversation"
                        :subagent-id="subagentIn(conversation)!"
                        :focused="conversation.conversationId === activeId"
                        :closable="split"
                        @focus="setActive(conversation.conversationId)"
                        @close="closePane(conversation.conversationId)"
                    />
                </template>
            </div>
            <!-- Beside the panes, under the tabs: the focused chat's checklist and remaining usage. -->
            <ChatSideRail v-if="showsRail" :conversation="only" />
        </div>
    </div>
</template>

<style scoped>
/* Equal columns, hairline between, nothing ranking one above another: a focused-pane accent used to imply keystroke routing that the caret already shows. */
.chat-panes :deep(.chat-pane) {
    flex: 1 1 0;
    min-width: var(--min-pane);
}
.chat-panes :deep(.chat-pane + .chat-pane) {
    border-left: 1px solid var(--color-line);
}
/* The pane reserves the out-of-flow rail width through `--capacity-rail`. */
</style>
