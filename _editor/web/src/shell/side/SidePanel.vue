<script setup lang="ts">
import { ContextMenu, ResizeSeam, sideBarSeatId } from "@intentic/ui";
import { loadChunk } from "@intentic/ui/chunk";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { type Component, computed, defineAsyncComponent, nextTick, ref, useId, watch } from "vue";
import {
    chatFills,
    chatInSidePanel,
    chatParked,
    chatTucked,
    setChatTucked,
    showChat,
    showPage,
} from "../../models/conversations/panel/chatPanelLayout";
import { composerFocus, focusComposer } from "../../models/conversations/tabs/useChat-tabs";
import { registerBuiltin } from "../../workbench/commands/builtinCommands";
import { commandsWhileMounted } from "../../workbench/commands/useCommands";
import { fileTabMenu, type TabStripActions, tabStripMenu } from "../../workbench/commands/tabMenu";
import PaneFreshness from "../../workbench/notifications/PaneFreshness.vue";
import ViewBoundary from "../../components/crash/ViewBoundary.vue";
import { turnPressed } from "@intentic/ui/motion";
import { foldPanel } from "../../workbench/window/foldPanel";
import { chatSlot } from "../../workbench/window/panelSlots";
import { toAppPx, toScreenPx, uiLength } from "../../workbench/window/uiScale";
import { defaultChatWidth, MIN_CHAT_WIDTH, MIN_PANE_PX, roomBesideChat, useLayout } from "../../workbench/window/useLayout";
import { besideChat, besideFills, sideTucked, sideTuckedStrip, TUCK_BELOW_PX, TUCKED_STRIP_PX } from "./sideLayout";
import { FILE_SIDE_VIEW, FileSideInputSchema } from "../../workbench/side/sideFileInput";
import {
    activateTab,
    closeAllTabs,
    closeOtherTabs,
    closeTab,
    closeTabs,
    closeTabsByReader,
    cycleTab,
    keepTab,
    reopenClosedTab,
    revealTab,
    setSplit,
    setTucked,
    type SideTab,
    useSidePanel,
} from "../../workbench/side/sideTabs";
import {
    describeTab,
    drawnSideTab,
    homeOf,
    shownSideActive,
    shownSideTabs,
    type SideViewEntry,
    type SideViewLabel,
    sideViewOf,
} from "../../workbench/side/sideViews";
import SideBarActions from "./SideBarActions.vue";
import SideBarSeat from "./SideBarSeat.vue";
import PageSpine from "./PageSpine.vue";
import { usePanelEdge } from "./sideEdge";
import { useSideGlance } from "./sideGlance";
import SideGlyph from "./SideGlyph.vue";
import SideBookmark from "./SideBookmark.vue";
import SideStrip, { type SideStripItem } from "./SideStrip.vue";
import SideTucked from "./SideTucked.vue";
import SideUnavailable from "./SideUnavailable.vue";

// THE SHELL'S RIGHT-HAND COLUMN: what the reader opened beside the section the rail put in the main area, and the chat,
// unless it is in a window of its own. With both, they stand side by side, each the full height, the chat in the width it
// always had (`ui-chat-width`) and what was opened taking the whole middle over the section (sideLayout.ts), or, split,
// a column of its own (`ui-side-beside-width`) with the section beside it. Never stacked over the chat in its column: a
// preview became a phone-sized box there, code wrapped on every line, and the chat lost the room its transcript reads in.

// `floating`: drawn in a popped-out chat's window, beside the chat rather than over it, at that window's own width.
const { floating = false } = defineProps<{ floating?: boolean }>();

const t = useT();
const layout = useLayout();
const panel = useSidePanel();
const uid = useId();

// The panel's root: what a glance is placed from, and whose window's clipboard Copy Path writes to (a popped-out chat's, too).
const rootEl = ref<HTMLElement>();

const tabsOnScreen = computed(() => shownSideTabs.value.length > 0);
// The chat beside the tabs: two columns, the tabs filling the middle or, split, their own width. Alone, either takes the
// whole panel.
const beside = computed(() => !floating && besideChat.value);
const fills = computed(() => !floating && besideFills.value);
// Folded into their icons (sideLayout.ts): a strip beside the open chat, else in the bookmark on the window's edge
// (SideBookmark.vue), which takes no width. Never in a popped-out chat's window, which sizes its panel by itself.
const tucked = computed(() => !floating && tabsOnScreen.value && sideTucked.value);
const tabsBookmarked = computed(() => tucked.value && !sideTuckedStrip.value);
// The tabs with the panel to themselves, the chat living elsewhere: the column's width is the chat's preference.
const tabsAlone = computed(() => !floating && !beside.value && tabsOnScreen.value && !chatInSidePanel.value);
// The chat folded into that bookmark (ChatTucked.vue), mounted behind the panel's edge at its own width, as tucked tabs are.
const chatFolded = computed(() => !floating && chatInSidePanel.value && chatTucked.value);
const columnless = computed(() => (chatFolded.value && !tabsOnScreen.value) || tabsBookmarked.value);
// The chat with the panel to itself: the panel's edge is the chat's, and folds it the way the tabs' edge folds them.
const chatAlone = computed(() => !floating && !beside.value && !tabsAlone.value && chatInSidePanel.value);
// The chat over the page beside it (chatPanelLayout.ts `chatFills`): the panel spans the page's cell as well as its own,
// the page's spine at its start. Never in a popped-out chat's window, whose panel has no page beside it.
const covers = computed(() => !floating && chatFills.value);
// Either way the panel is what the window shows in its middle, standing in for the page's landmark (ShellDesktop.vue).
const spans = computed(() => fills.value || covers.value);
// Anything asking for the caret (New agent, a shortcut) wants the chat's composer on screen: tucked, the quick bar opens
// with it (ChatQuickBar.vue) and the page keeps its width; otherwise the chat comes out of its bookmark.
watch(composerFocus, () => {
    if (chatInSidePanel.value && !chatParked.value) {
        showChat();
    }
});

// The panel's left edge, sizing whatever stands there (sideEdge.ts).
const { edgeSeam, edgePreview, edgeBounds } = usePanelEdge({ floating, beside, fills, tucked, tabsAlone, chatAlone, columnless, covers });
// Between the two columns. Filling, what was opened takes whatever the chat leaves; split, the seam trades width between
// the two, so the section in the main area never moves under it. Either way what was opened keeps one pane's width.
// Drawn past half its floor, the chat folds into its bookmark here too.
const chatSeam = computed<number>({
    get: () => toScreenPx(layout.chatWidth.value),
    set: (px) => {
        if (toAppPx(px) < TUCK_BELOW_PX) {
            setChatTucked(true);
            return;
        }
        const before = layout.chatWidth.value;
        layout.setChatWidth(toAppPx(px));
        // Tucked, the chat trades width with the section beyond the strip, not with the hidden column.
        if (!fills.value && !tucked.value) {
            layout.setBesideWidth(layout.besideWidth.value - (layout.chatWidth.value - before));
        }
    },
});
const chatSeamMax = computed(() =>
    Math.max(
        MIN_CHAT_WIDTH,
        layout.chatWidth.value +
            (tucked.value ? roomBesideChat() - TUCKED_STRIP_PX : fills.value ? roomBesideChat() : layout.besideWidth.value) -
            MIN_PANE_PX,
    ),
);
// Split, both shrink with a window too narrow for their sum, the chat in proportion to its width but never under its
// floor, so its composer keeps its controls; what was opened gives way first. Filling, the chat holds its width.
// Tucked, the column keeps the width it had, out of sight behind the panel's edge: what is framed in it is never resized,
// so it comes back exactly as it was.
const tuckedWidth = (): number => (beside.value ? (panel.split.value ? layout.besideWidth.value : roomBesideChat()) : layout.chatWidth.value);
// Looked at through its icon (sideGlance.ts), that same column is drawn scaled down in a card beside the icons, its bar
// cropped off; still inert, so the card under it takes the pointer.
const { frame: glance, look, stay, leave: unglance, end: endGlance } = useSideGlance(rootEl, tucked);
const glanceStyle = computed(() => {
    if (glance.value === undefined) {
        return undefined;
    }
    const { x, y, scale, bar, radius } = glance.value.column;
    return {
        transformOrigin: `100% 0`,
        transform: `translate(${x}px, ${y}px) scale(${scale})`,
        clipPath: `inset(${bar}px 0 0 0 round 0 0 ${radius}px ${radius}px)`,
    };
});
const glanceCard = computed(() => {
    const item = glance.value === undefined ? undefined : items.value.find(({ id }) => id === drawnSideTab.value);
    if (glance.value === undefined || item === undefined) {
        return undefined;
    }
    const { left, top, width, height, title } = glance.value.card;
    return { ...item, box: { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` }, titleHeight: `${title}px` };
});
const tabsStyle = computed(() =>
    tucked.value
        ? { width: uiLength(tuckedWidth()), ...glanceStyle.value }
        : beside.value && !fills.value
          ? { flex: `0 1 ${uiLength(layout.besideWidth.value)}` }
          : undefined,
);
const tabsClass = computed(() =>
    tucked.value
        ? `absolute inset-y-0 right-full ${glance.value === undefined ? `invisible` : `z-40`}`
        : beside.value && !fills.value
          ? `relative`
          : // Filling the page's place it has the page's round corners (iconRail.css), which what it holds would paint over.
            `relative flex-1 overflow-hidden rounded-[inherit]`,
);
const chatStyle = computed(() => {
    if (chatFolded.value) {
        return { width: uiLength(layout.chatWidth.value) };
    }
    if (!beside.value) {
        return undefined;
    }
    return fills.value
        ? { flex: `0 0 ${uiLength(layout.chatWidth.value)}` }
        : { flex: `1 1 ${uiLength(layout.chatWidth.value)}`, minWidth: uiLength(MIN_CHAT_WIDTH) };
});
// Folded, the chat keeps its width out of sight behind the panel's edge, invisible and inert: its transcript keeps its
// place and nothing in it takes focus. `relative` (the seam's anchor) only while it stands: beside `absolute` on one
// element it wins, Tailwind writing it later, and kept the folded chat's whole width in the row as an empty bar beside
// its strip (2026-11-30).
const chatClass = computed(() =>
    chatFolded.value
        ? `absolute inset-y-0 left-full invisible`
        : beside.value
          ? `side-over relative`
          : covers.value
            ? `side-over relative flex-1`
            : `relative flex-1`,
);
// Filling, or the chat covering the page, the panel spans the main area's cell as well as its own; the section stays
// mounted under it (ShellDesktop). In the main area's row by name, which is the second on Intentic OS's screen, under its bar.
const panelStyle = computed(() => (spans.value ? { gridRow: `workspace`, gridColumn: `workspace-start / side-end` } : { gridArea: `side` }));

// One element id per tab for as long as the panel lives, since a tab's own id is JSON and no fit for an attribute.
const domIds = new Map<string, string>();
const domIdOf = (id: string): string => {
    const known = domIds.get(id);
    if (known !== undefined) {
        return known;
    }
    const minted = `${uid}-tab-${domIds.size}`;
    domIds.set(id, minted);
    return minted;
};

// One async component per side view, kept for the panel's life, so switching tabs never reloads a body. Loaded through
// `loadChunk` like every other lazy surface: a body whose chunk went stale under a long-lived window reloads the window
// once, rather than leaving its tab drawn over nothing. (A failed load is not kept: the async component retries it the
// next time the body mounts.)
const bodies = new WeakMap<SideViewEntry, Component>();
const bodyOf = (tab: SideTab): Component => {
    const entry = sideViewOf(tab.view);
    if (entry === undefined) {
        return SideUnavailable;
    }
    const known = bodies.get(entry);
    if (known !== undefined) {
        return known;
    }
    const body = defineAsyncComponent(() => loadChunk(entry.component));
    bodies.set(entry, body);
    return body;
};

// A tab whose side view is not registered still draws, under the only name it has left: the view's own id.
const labelOf = (tab: SideTab): SideViewLabel => describeTab(tab) ?? { title: tab.view.slice(tab.view.lastIndexOf(`/`) + 1), icon: `extensions` };
const items = computed<readonly SideStripItem[]>(() => shownSideTabs.value.map((tab) => ({ id: tab.id, label: labelOf(tab) })));

// The bodies, as the tabs they draw: one per tab, except a shared view's tabs, which have one between them (sideViews.ts),
// given the input of whichever of them is on screen, else its first. In a list of their own, after the others, so tabs
// coming and going never move a shared body in the document, which would reload what is framed in it.
interface SideBody {
    readonly key: string;
    readonly tab: SideTab;
}
const ownBodies = computed<readonly SideBody[]>(() =>
    panel.tabs.value.flatMap((tab) => (sideViewOf(tab.view)?.shared === true ? [] : [{ key: tab.id, tab }])),
);
const sharedBodies = computed<readonly SideBody[]>(() => {
    const views = [...new Set(panel.tabs.value.filter((tab) => sideViewOf(tab.view)?.shared === true).map((tab) => tab.view))];
    return views.flatMap((view) => {
        const ofView = panel.tabs.value.filter((tab) => tab.view === view);
        const tab = ofView.find((candidate) => candidate.id === drawnSideTab.value) ?? ofView[0];
        return tab === undefined ? [] : [{ key: `shared:${view}`, tab }];
    });
});
const activeTab = computed(() => shownSideTabs.value.find((tab) => tab.id === shownSideActive.value));
const activeHome = computed(() => (activeTab.value === undefined ? undefined : homeOf(activeTab.value)));

// "Open in …" moves the thing into the main area, so its tab has nothing left to show beside it: a move, not a close, so
// Reopen Closed Tab does not bring it back here.
const openHome = (tab: SideTab): void => {
    const home = homeOf(tab);
    if (home !== undefined) {
        // In the step that puts its section up, so the screen turns from the one to the other and shows nothing between.
        void Promise.resolve(home.open()).finally(() => closeTabs(new Set([tab.id])));
    }
};

// The tabs right of one, among those on screen.
const toRightOf = (id: string): ReadonlySet<string> => {
    const at = shownSideTabs.value.findIndex((tab) => tab.id === id);
    return new Set(at === -1 ? [] : shownSideTabs.value.slice(at + 1).map((tab) => tab.id));
};

// A press on another tab turns the column to it, and closing the tab on screen turns it to the one that takes its place; the
// last one closed folds the column into its edge. A tab closed behind the one on screen, or tucked away, takes only itself.
const turnTo = (id: string): void => {
    if (id !== shownSideActive.value) {
        void turnPressed(() => activateTab(id));
    }
};
const closing = (ids: ReadonlySet<string>, close: () => void): void => {
    if (tucked.value || shownSideActive.value === undefined || !ids.has(shownSideActive.value)) {
        close();
    } else if (shownSideTabs.value.every((tab) => ids.has(tab.id))) {
        foldPanel(`tabs`, close);
    } else {
        void turnPressed(close);
    }
};
const shut = (id: string): void => closing(new Set([id]), () => closeTab(id));
const shutAll = (): void => closing(new Set(shownSideTabs.value.map((tab) => tab.id)), closeAllTabs);
const shutOthers = (id: string): void => closing(new Set(shownSideTabs.value.filter((tab) => tab.id !== id).map((tab) => tab.id)), () => closeOtherTabs(id));
const shutToRight = (id: string): void => {
    const ids = toRightOf(id);
    closing(ids, () => closeTabsByReader(ids));
};

// Tucking from a press inside the column hands the keyboard to the icons (the strip's or the bookmark's), and a press on
// one hands it to the tab it brought back, so the keyboard never lands on what just went out of sight.
const stripEl = ref<InstanceType<typeof SideTucked>>();
const bookmarkEl = ref<InstanceType<typeof SideBookmark>>();
const tuckAway = (): void => {
    const hadFocus = rootEl.value?.querySelector(`.side-tabs`)?.contains(document.activeElement) === true;
    foldPanel(`tabs`, () => {
        setTucked(true);
        if (hadFocus) {
            void nextTick(() => stripEl.value?.focusActive() ?? bookmarkEl.value?.focusTabs());
        }
    });
};
const revealFromStrip = (id: string): void => {
    endGlance();
    const hadFocus = rootEl.value?.querySelector(`.side-tucked`)?.contains(document.activeElement) === true;
    foldPanel(`tabs`, () => {
        revealTab(id);
        if (hadFocus) {
            void nextTick(() => document.getElementById(domIdOf(id))?.focus());
        }
    });
};
const toggleTucked = (): void => (tucked.value ? foldPanel(`tabs`, () => setTucked(false)) : tuckAway());

// The chat's own fold hands the keyboard over the same way: to the bookmark when it goes from under the caret, and back
// to the composer when the bookmark brings it back.
watch(chatFolded, (folded) => {
    if (folded && rootEl.value?.querySelector(`.side-chat`)?.contains(document.activeElement) === true) {
        void nextTick(() => bookmarkEl.value?.focusChat());
    }
});
// The spine's press hands the keyboard to the page it brought back, which is the window's main landmark again.
const revealPage = (): void => {
    const hadFocus = rootEl.value?.querySelector(`.page-spine`)?.contains(document.activeElement) === true;
    showPage();
    if (hadFocus) {
        void nextTick(() => document.getElementById(`main-content`)?.focus());
    }
};
const revealChat = (): void => {
    const hadFocus = rootEl.value?.querySelector(`.side-chat-tucked`)?.contains(document.activeElement) === true;
    foldPanel(`chat`, () => {
        setChatTucked(false);
        if (hadFocus) {
            focusComposer();
        }
    });
};

// The file-tab menu every strip shares (tabMenu.ts), with the side panel's own way out: into the tab's section.
const tabMenuRef = ref<{ show: (event: Event) => void }>();
// The tab right-clicked; undefined for the strip's empty space, which shows the strip-wide rows alone.
const menuTab = ref<SideTab>();
const stripActions = computed<TabStripActions>(() => ({
    closeAll: shownSideTabs.value.length === 0 ? undefined : shutAll,
    reopen: panel.canReopen.value ? reopenClosedTab : undefined,
}));
const menuItems = computed<MenuItem[]>(() => {
    const tab = menuTab.value;
    if (tab === undefined) {
        return tabStripMenu(`side`, stripActions.value);
    }
    const home = homeOf(tab);
    const path = tab.view === FILE_SIDE_VIEW ? FileSideInputSchema.safeParse(tab.input).data?.path : undefined;
    const others = shownSideTabs.value.length > 1;
    return fileTabMenu(`side`, {
        reopen: stripActions.value.reopen,
        closeAll: others ? shutAll : undefined,
        keep: tab.id === panel.peek.value ? () => keepTab(tab.id) : undefined,
        place:
            home === undefined
                ? undefined
                : {
                      label: t(`shell.sidePanel.openIn`, { section: home.label }),
                      icon: `arrow-up-right`,
                      command: `side.openInSection`,
                      run: () => openHome(tab),
                  },
        close: () => shut(tab.id),
        closeOthers: others ? () => shutOthers(tab.id) : undefined,
        closeToRight: toRightOf(tab.id).size === 0 ? undefined : () => shutToRight(tab.id),
        copyPath: path === undefined ? undefined : { path, root: () => rootEl.value },
    });
});
// `id` is undefined for the strip's empty space; with nothing to offer there the browser's own menu is left alone.
const onTabMenu = (id: string | undefined, event: MouseEvent): void => {
    endGlance();
    menuTab.value = id === undefined ? undefined : shownSideTabs.value.find((tab) => tab.id === id);
    if (menuTab.value === undefined && tabStripMenu(`side`, stripActions.value).length === 0) {
        return;
    }
    event.preventDefault();
    tabMenuRef.value?.show(event);
};

const acting = (act: (tab: SideTab) => void) => (): void => {
    if (activeTab.value !== undefined) {
        act(activeTab.value);
    }
};
commandsWhileMounted(() => [
    registerBuiltin(`side.nextTab`, () => cycleTab(1, shownSideTabs.value)),
    registerBuiltin(`side.previousTab`, () => cycleTab(-1, shownSideTabs.value)),
    registerBuiltin(
        `side.closeTab`,
        acting((tab) => shut(tab.id)),
    ),
    registerBuiltin(
        `side.closeOtherTabs`,
        acting((tab) => shutOthers(tab.id)),
    ),
    registerBuiltin(
        `side.closeTabsToRight`,
        acting((tab) => shutToRight(tab.id)),
    ),
    registerBuiltin(`side.closeAllTabs`, shutAll),
    registerBuiltin(`side.reopenClosedTab`, reopenClosedTab),
    registerBuiltin(
        `side.keepTab`,
        acting((tab) => keepTab(tab.id)),
    ),
    registerBuiltin(`side.openInSection`, acting(openHome)),
    registerBuiltin(`side.toggleSplit`, () => setSplit(fills.value)),
    registerBuiltin(`side.toggleTucked`, toggleTucked),
]);
</script>

<template>
    <!-- `flex-row`: with the chat here too, the two stand side by side rather than one over the other. -->
    <div
        ref="rootEl"
        :id="spans ? `main-content` : undefined"
        :role="spans ? `main` : `complementary`"
        :tabindex="spans ? -1 : undefined"
        class="side-panel relative flex min-h-0 min-w-0 bg-card"
        :class="{ 'side-fills icon-rail-page': spans, 'side-over': !spans && !columnless }"
        data-area="side-panel"
        :data-turn-panel="chatAlone ? `chat@right` : undefined"
        :style="panelStyle"
    >
        <!-- What was opened beside: the strip, then every tab's body stacked in one box, the one on screen visible. -->
        <!-- Tucked, it stays mounted at its own width, invisible and inert behind the panel's edge: nothing framed in it
             reloads or resizes, and the strip below stands in its place. -->
        <section
            v-if="tabsOnScreen"
            data-turn-panel="tabs@right"
            class="side-tabs flex min-h-0 min-w-0 flex-col"
            :class="tabsClass"
            :style="tabsStyle"
            :inert="tucked ? true : undefined"
            :aria-label="t(`shell.sidePanel.tabs`)"
        >
            <!-- The panel's one bar: the tabs, the toolbar of the tab on screen, the panel's own presses. `.view-header`, so
                 the desktop app's window buttons take their corner from this bar when it reaches it; `tabbar`, the container
                 a file's hoisted controls size their words against, as in the Workspace's tab row (EditorPane.vue). -->
            <div class="view-header @container/tabbar flex items-stretch">
                <SideStrip
                    :tabs="items"
                    :active="shownSideActive"
                    :peek="panel.peek.value"
                    :dom-id="domIdOf"
                    @select="turnTo"
                    @keep="keepTab"
                    @close="shut"
                    @contextmenu="onTabMenu"
                />
                <!-- Where each tab's body hangs its toolbar (sideBar.ts), the seat of the tab on screen shown, ended by a rule
                     that keeps its presses apart from the panel's own; nothing at all for a tab with no toolbar. -->
                <div
                    v-for="tab in panel.tabs.value"
                    :key="tab.id"
                    :id="sideBarSeatId(domIdOf(tab.id))"
                    class="min-w-0 items-center pl-2 after:ml-1.5 after:h-4 after:w-px after:shrink-0 after:bg-line empty:hidden"
                    :class="tab.id === shownSideActive ? `flex` : `hidden`"
                ></div>
                <SideBarActions :home="activeTab === undefined ? undefined : activeHome?.label" @home="activeTab && openHome(activeTab)" />
            </div>
            <!-- Every body stays mounted and in place: a hidden preview is never detached (which would reload the app) and a
                 file keeps where it was scrolled to. Hidden ones are invisible and inert, so nothing in them takes focus.
                 `inert` is bound to undefined, not false, on the one shown: Vue writes a false one as `inert="false"`, and
                 the attribute's presence alone makes a subtree inert. -->
            <div class="relative min-h-0 flex-1 bg-canvas">
                <div
                    v-for="{ key, tab } in ownBodies"
                    :key="key"
                    :id="`${domIdOf(tab.id)}-body`"
                    role="tabpanel"
                    :aria-labelledby="domIdOf(tab.id)"
                    class="absolute inset-0 flex min-h-0 flex-col"
                    :class="tab.id === drawnSideTab ? `` : `invisible`"
                    :inert="tab.id === drawnSideTab ? undefined : true"
                >
                    <!-- Per tab, and quiet while hidden, so a slow read in a hidden tab never speaks for the one shown. -->
                    <SideBarSeat :seat="sideBarSeatId(domIdOf(tab.id))">
                        <PaneFreshness :quiet="tucked || tab.id !== shownSideActive">
                            <ViewBoundary :at="tab.id"><component :is="bodyOf(tab)" :input="tab.input" :jump="panel.jumps.value[tab.id]" /></ViewBoundary>
                        </PaneFreshness>
                    </SideBarSeat>
                </div>
                <div
                    v-for="{ key, tab } in sharedBodies"
                    :key="key"
                    :id="`${domIdOf(tab.id)}-body`"
                    role="tabpanel"
                    :aria-labelledby="domIdOf(tab.id)"
                    class="absolute inset-0 flex min-h-0 flex-col"
                    :class="tab.id === drawnSideTab ? `` : `invisible`"
                    :inert="tab.id === drawnSideTab ? undefined : true"
                >
                    <!-- Per tab, and quiet while hidden, so a slow read in a hidden tab never speaks for the one shown. -->
                    <SideBarSeat :seat="sideBarSeatId(domIdOf(tab.id))">
                        <PaneFreshness :quiet="tucked || tab.id !== shownSideActive">
                            <ViewBoundary :at="tab.id"><component :is="bodyOf(tab)" :input="tab.input" :jump="panel.jumps.value[tab.id]" /></ViewBoundary>
                        </PaneFreshness>
                    </SideBarSeat>
                </div>
            </div>
        </section>

        <!-- The card a glance at a tucked tab is held in, the column above drawn over it, under the tab's name. Not in the
             tab order nor read out: a press on it is the press on its icon. -->
        <div
            v-if="glanceCard"
            class="ui-panel side-glance absolute z-30 cursor-pointer"
            :style="glanceCard.box"
            aria-hidden="true"
            @pointerenter="stay"
            @pointerleave="unglance"
            @click="revealFromStrip(glanceCard.id)"
        >
            <div class="flex min-w-0 items-center gap-2 px-3 text-xs text-content" :style="{ height: glanceCard.titleHeight }">
                <SideGlyph :label="glanceCard.label" quiet class="shrink-0" />
                <span class="truncate">{{ glanceCard.label.title }}</span>
            </div>
        </div>

        <!-- What was opened, tucked away beside the open chat: its tabs as icons in a strip where the column stood. -->
        <SideTucked
            v-if="tucked && !tabsBookmarked"
            ref="stripEl"
            :tabs="items"
            :active="shownSideActive"
            @reveal="revealFromStrip"
            @close="shut"
            @contextmenu="onTabMenu"
            @glance="look"
            @unglance="unglance"
        />

        <!-- Whatever is folded onto the window's edge, in one bookmark halfway down it: the tabs tucked there, then the chat. -->
        <SideBookmark
            v-if="tabsBookmarked || chatFolded"
            ref="bookmarkEl"
            :tabs="tabsBookmarked ? items : []"
            :active="shownSideActive"
            :chat="chatFolded"
            @reveal="revealFromStrip"
            @reveal-chat="revealChat"
            @close="shut"
            @contextmenu="onTabMenu"
            @glance="look"
            @unglance="unglance"
        />

        <!-- The page the chat covers, as its spine where it stood: what it is, and the press that brings it back. -->
        <PageSpine v-if="covers" @show="revealPage" />

        <!-- The chat's slot, the same element for as long as the chat lives here: tabs coming and going beside it never
             move the chat, so its transcript keeps its place. -->
        <section
            v-if="chatInSidePanel"
            :data-turn-panel="chatAlone ? undefined : `chat@right`"
            class="side-chat flex min-h-0 min-w-0 flex-col"
            :class="chatClass"
            :style="chatStyle"
            :inert="chatFolded ? true : undefined"
        >
            <div ref="chatSlot" class="contents"></div>
            <!-- Between the two columns: the chat's width, traded with the column beside it; tucked, between the strip and
                 the chat, sizing the chat alone. -->
            <ResizeSeam
                v-if="beside"
                v-model="chatSeam"
                place="edge"
                pane="after"
                :min="toScreenPx(TUCKED_STRIP_PX)"
                :max="toScreenPx(chatSeamMax)"
                :reset="toScreenPx(defaultChatWidth())"
                :title="t(`ui.resizeSeam.doubleClickResets`)"
            />
        </section>

        <!-- The panel's left edge, sizing the column that stands there. Last, so it draws over either column's bar. -->
        <ResizeSeam
            v-model="edgeSeam"
            place="edge"
            pane="after"
            :preview="edgePreview"
            :min="toScreenPx(edgeBounds.min)"
            :max="toScreenPx(edgeBounds.max)"
            :reset="toScreenPx(edgeBounds.reset)"
            :title="t(`ui.resizeSeam.doubleClickResets`)"
        />

        <ContextMenu ref="tabMenuRef" :model="menuItems" :min-width="12" />
    </div>
</template>
