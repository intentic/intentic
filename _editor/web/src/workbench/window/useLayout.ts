import { sandboxRef } from "@intentic/extension-api";
import { computed, readonly, shallowRef } from "vue";
import { boolPreference, definePreference, enumPreference, numberPreference } from "@intentic/ui/preference";
import { useAudience } from "../../app/useAudience";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import type { ExplorerFilters } from "../../features/workspace/explorer/explorerFilter";
import { ICON_RAIL_SCREEN_PX } from "./iconRailWidth";
import { toAppPx } from "./uiScale";
import { readWindowState, writeWindowState } from "./windowStore";

// What the one workspace sidebar shows: file explorer, agent-changes review, or the snapshot timeline.
export type SidebarPanel = "files" | "changes" | "history";
// How a diff renders its two sides, one setting for every diff surface (see DIFF_LAYOUT_KEY).
export type DiffLayout = "split" | "unified";
// Where a diff lands the reader (see DIFF_OPEN_KEY); `top` is Monaco's default, the other two are reading strategies
// turned into a hunk by codeLanding.ts.
export type DiffOpen = "top" | "imports" | "biggest";
// How a document's diff reads: tracked changes over its text, or both versions drawn whole.
// A document's diff readings: the change drawn (a redline where a viewer can draw one, tracked changes over the
// text otherwise), the text reading on its own, or both versions whole.
export type DiffDocument = "changes" | "text" | "sides";

const WIDTH_KEY = `ui-chat-width`;

// Every width here is in app pixels (uiScale.ts owns the screen-pixel conversion), not screen pixels; nothing in this
// file converts.
// Shared by chat panes and their column floor; a mismatch reintroduces a scrollbar, not a narrower layout.
export const MIN_PANE_PX = 352;

// A column folded to a strip where it stood: tucked tabs' icons (shell/side/SideTucked.vue), a covered page's spine
// (shell/side/PageSpine.vue).
export const STRIP_PX = 32;

// Default leaves slack above the floor for the composer's optional controls; max stays under the viewport.
export const DEFAULT_CHAT_WIDTH = 432;
const NARROW_DEFAULT_CHAT_WIDTH = 360;
const MIN_CHAT_WIDTH = MIN_PANE_PX;
const MAX_CHAT_WIDTH = 4000;

const NARROW_DESKTOP_MAX_PX = 1280;
const isNarrowDesktop = (width: number): boolean => width < NARROW_DESKTOP_MAX_PX && width >= 768;

// Exported so <ResizeSeam> reads the same bounds and reset value the setters enforce, rather than a second copy that
// could drift.
export const defaultChatWidth = (): number => (isNarrowDesktop(window.innerWidth) ? NARROW_DEFAULT_CHAT_WIDTH : DEFAULT_CHAT_WIDTH);
export { MIN_CHAT_WIDTH };

// Floor is set by what the sidebar's header controls need (~269px), not by how narrow a file tree could go.
const SIDEBAR_WIDTH_KEY = `ui-workspace-sidebar-width`;
const SIDEBAR_COLLAPSED_KEY = `ui-workspace-sidebar-collapsed`;
const DEFAULT_SIDEBAR_WIDTH = 288;
const NARROW_DEFAULT_SIDEBAR_WIDTH = 240;
export const MIN_SIDEBAR_WIDTH = 272;
export const MAX_SIDEBAR_WIDTH = 600;

// A fixed width, not a ratio: a percentage could squeeze the diff below a readable width as the window resizes. Its
// floor matches MIN_PANE_PX; the opener also clamps it to half its container.
const SIDE_PANE_WIDTH_KEY = `ui-workspace-side-pane-width`;
// Exported so the seam's double-click reset uses the same number, rather than a second copy that could drift.
export const DEFAULT_SIDE_PANE_WIDTH = 560;
const MIN_SIDE_PANE_WIDTH = MIN_PANE_PX;
const MAX_SIDE_PANE_WIDTH = 4000;

// The column what was opened beside takes next to a side-docked chat (shell/side): its own width, since a preview or a
// file wants far more room than a chat column, and stacking it over the chat would leave both too short to use.
const BESIDE_WIDTH_KEY = `ui-side-beside-width`;

// The agent review panel's own file list width, separate from the workspace explorer's since the two never appear
// together and a review list needs room for full paths.
const REVIEW_LIST_WIDTH_KEY = `ui-agent-review-list-width`;
const DEFAULT_REVIEW_LIST_WIDTH = 288;
const NARROW_DEFAULT_REVIEW_LIST_WIDTH = 240;
export const MIN_REVIEW_LIST_WIDTH = 180;
export const MAX_REVIEW_LIST_WIDTH = 800;

export const defaultSidebarWidth = (): number => (isNarrowDesktop(window.innerWidth) ? NARROW_DEFAULT_SIDEBAR_WIDTH : DEFAULT_SIDEBAR_WIDTH);
export const defaultReviewListWidth = (): number =>
    isNarrowDesktop(window.innerWidth) ? NARROW_DEFAULT_REVIEW_LIST_WIDTH : DEFAULT_REVIEW_LIST_WIDTH;

// Only the open state lives here; height belongs to the shared TerminalPanel. Tied to the active sandbox, so toggling
// it in one sandbox doesn't affect another's layout.
const terminalOpenKey = (sandboxId: string | undefined): string => `intentic.terminalOpen.${sandboxId ?? `local`}`;
const parseTerminalOpen = (raw: string): boolean | undefined => (raw === `1` ? true : raw === `0` ? false : undefined);

// Which panel the workspace sidebar shows; persists like the terminal's open state.
const SIDEBAR_PANEL_KEY = `ui-workspace-sidebar-panel`;

// Off by default, hiding ignored entries (node_modules, dist, etc.) from the tree; separate from search's own
// includeIgnored, since listing and searching answer different questions.
const SHOW_IGNORED_KEY = `ui-workspace-show-ignored`;

// Off by default; hides files pages/workspace/explorerFilter.ts counts as tests, since a package with specs beside its
// sources reads as more code than it is.
const HIDE_TESTS_KEY = `ui-workspace-hide-tests`;

// Three-valued: `auto` follows the audience (a maker's tree leaves tooling out, a developer's keeps it), and a press
// either way records an override that outlives the answer changing.
const HIDE_TECHNICAL_KEY = `ui-workspace-hide-technical`;

// Off by default for every diff surface, so comment-only edits don't read as code changes.
const SHOW_COMMENTS_KEY = `ui-diff-show-comments`;

// On by default for the file viewer, the opposite of the diff setting: reading a file is reading its comments too, so
// hiding them is an opt-in "just the code" mode.
const HIDE_FILE_COMMENTS_KEY = `ui-file-hide-comments`;

// Side-by-side or inline, for every diff surface at once; a reading habit, not a file property (DiffToolbar owns the
// control). Ignored on mobile, where two panes don't fit.
const DIFF_LAYOUT_KEY = `ui-diff-layout`;

// Whether a markdown or text diff reads as tracked changes rather than code, for every such diff at once. Code until a
// press on the diff's own bar says otherwise, however the sandbox runs: a diff opens alike hands-on and hands-off.
const DIFF_PROSE_KEY = `ui-diff-prose`;

// How a document's diff (a .docx, a .pdf, a deck) reads, for every such diff at once: `changes` is tracked changes over
// the text the sandbox renders from it, `sides` is both versions drawn whole by the format's own viewer.
const DIFF_DOCUMENT_KEY = `ui-diff-document`;

// Where a diff opens the reader; Monaco's own landing (first change) is usually the import list rather than the change
// under review.
// - imports: first change past the import list; the default, since nothing above it can be missed.
// - biggest: the block with the most changed lines; a triage setting that gives up reading order.
// - top: Monaco's own landing, no cleverness.
// None of the three hides anything; the overview ruler still marks every hunk in the file.
const DIFF_OPEN_KEY = `ui-diff-open`;

// On by default: costs a document nothing (draws in already-unused gutter space) and a reader who's never seen it can't
// ask for it.
const MARKDOWN_OUTLINE_KEY = `ui-markdown-outline`;

// How the home groups a folder's files (the Kind | Date switch on its bar, homeOrder.ts `HomeArrange`). One choice for
// every folder rather than one per folder: a view that rearranges itself by which folder it is in reads as random.
const HOME_ARRANGE_KEY = `ui-home-arrange`;

// Shell-layout state: chat width, sidebar width/collapse, terminal open state; app-local since these are
// layout concepts, not @intentic/ui primitives. Everything below is a preference shared across every window except
// `terminalOpen`, which is per-window, per-sandbox state held via windowStore.ts. Every one is the signed-in account's
// (@intentic/ui/preference), so each account on one browser keeps its own. What the tree lists and how a diff or file
// reads also follows the account to other devices (app/accountPreferenceKeys.ts); sizes and positions do not, since a
// width that suits one screen is wrong on another.

// allow(module-state): the window's own width, which no sandbox switch changes
const windowWidthRef = shallowRef(globalThis.innerWidth ?? 0);
globalThis.addEventListener?.(`resize`, () => {
    windowWidthRef.value = globalThis.innerWidth;
});
/** The window's width in screen pixels, followed as it resizes, for a layout that changes shape with it. */
export const windowWidth = readonly(windowWidthRef);

// The room the rail leaves the page and the side panel together. `width`, in screen pixels, for a caller that follows the
// window's width reactively (`windowWidth`).
export const roomBesideRail = (width: number = window.innerWidth): number => toAppPx(width - ICON_RAIL_SCREEN_PX);

/**
 * THE CHAT'S EDGE STOPS WHERE THE PAGE BESIDE IT WOULD GET LESS THAN A PANE. Until 2026-12-15 it went to 95% of the room,
 * and a page left a sliver of it (the Agents board a column of rings) was worth nothing to anyone. Drawn on past half a
 * pane more, the chat covers the page instead (models/conversations/panel/chatPanelLayout.ts `chatFills`). The one bound
 * that moves, so the seam is handed a function rather than a constant; never under the chat's own floor.
 */
export const maxChatWidth = (width?: number): number => Math.max(MIN_CHAT_WIDTH, Math.min(MAX_CHAT_WIDTH, roomBesideRail(width) - MIN_PANE_PX));
const clampWidth = (px: number): number => Math.round(Math.max(MIN_CHAT_WIDTH, Math.min(px, maxChatWidth())));

// A popped-out chat's side panel (FloatingSection.vue), its own width since that window holds no rail and no section:
// at most all but one chat pane of it, and a little under half of it until dragged, room for a file beside the chat.
const FLOATING_SIDE_WIDTH_KEY = `ui-floating-side-width`;
export const maxFloatingSideWidth = (): number => Math.max(MIN_CHAT_WIDTH, toAppPx(window.innerWidth) - MIN_PANE_PX);
const clampFloatingSideWidth = (px: number): number => Math.round(Math.max(MIN_CHAT_WIDTH, Math.min(px, maxFloatingSideWidth())));
export const defaultFloatingSideWidth = (): number => clampFloatingSideWidth(toAppPx(window.innerWidth) * 0.45);

// Split, the beside column shares the room the rail and the chat leave with the section in the main area: at most all
// of it but one pane for that section, and half of it until dragged. Unsplit, it takes all of that room.
// `width`, in screen pixels, for a caller that follows the window's width reactively (shell/side/sideLayout.ts).
export const roomBesideChat = (width: number = window.innerWidth): number => roomBesideRail(width) - chatWidth.value;
const maxBesideWidth = (): number => Math.max(MIN_PANE_PX, roomBesideChat() - MIN_PANE_PX);
const clampBesideWidth = (px: number): number => Math.round(Math.max(MIN_PANE_PX, Math.min(px, maxBesideWidth())));
export const defaultBesideWidth = (): number => clampBesideWidth(roomBesideChat() / 2);

const clampSidebarWidth = (px: number): number => Math.round(Math.max(MIN_SIDEBAR_WIDTH, Math.min(px, MAX_SIDEBAR_WIDTH)));

const clampReviewListWidth = (px: number): number => Math.round(Math.max(MIN_REVIEW_LIST_WIDTH, Math.min(px, MAX_REVIEW_LIST_WIDTH)));

const clampSidePaneWidth = (px: number): number => Math.round(Math.max(MIN_SIDE_PANE_WIDTH, Math.min(px, MAX_SIDE_PANE_WIDTH)));

// Read against whichever sandbox is active, never a captured one, so a switch shows the terminal exactly as that
// sandbox was left and a toggle always belongs to the sandbox on screen.
const terminalOpen = sandboxRef<boolean>(() => readWindowState(terminalOpenKey(activeSandboxId.value), parseTerminalOpen) ?? false);

const chatWidth = numberPreference(WIDTH_KEY, clampWidth, defaultChatWidth);
// The chat's column as drawn: its stored width, given up down to its floor in a window narrower than the one it was set in,
// so the page beside it keeps its pane. Stored as it was, so the window widening again brings it back.
const chatFitWidth = computed(() => Math.min(chatWidth.value, maxChatWidth(windowWidthRef.value)));
const floatingSideWidth = numberPreference(FLOATING_SIDE_WIDTH_KEY, clampFloatingSideWidth, defaultFloatingSideWidth);
const sidebarWidth = numberPreference(SIDEBAR_WIDTH_KEY, clampSidebarWidth, defaultSidebarWidth);
const reviewListWidth = numberPreference(REVIEW_LIST_WIDTH_KEY, clampReviewListWidth, defaultReviewListWidth);
const sidePaneWidth = numberPreference(SIDE_PANE_WIDTH_KEY, clampSidePaneWidth, () => DEFAULT_SIDE_PANE_WIDTH);
const besideWidth = numberPreference(BESIDE_WIDTH_KEY, clampBesideWidth, defaultBesideWidth);
const sidebarCollapsed = boolPreference(SIDEBAR_COLLAPSED_KEY);
// A hands-off sandbox shows Changes only while something there needs a person (models/changes/needsLook.ts), so it is
// opened by a press and never by having been open last time.
const sidebarPanel = definePreference<SidebarPanel>({
    key: SIDEBAR_PANEL_KEY,
    read: (raw) => (raw === `history` || (raw === `changes` && !useAudience().maker.value) ? raw : `files`),
    write: (value) => value,
});
const showIgnored = boolPreference(SHOW_IGNORED_KEY);
const hideTests = boolPreference(HIDE_TESTS_KEY);
const hideTechnicalChoice = enumPreference(HIDE_TECHNICAL_KEY, [`auto`, `on`, `off`] as const, `auto`);
const hideTechnical = computed<boolean>(() =>
    hideTechnicalChoice.value === `auto` ? useAudience().maker.value : hideTechnicalChoice.value === `on`,
);
// The explorer's three switches as the one value every listing of the workspace filters by (explorerShows).
const explorerFilters = computed<ExplorerFilters>(() => ({
    showIgnored: showIgnored.value,
    hideTests: hideTests.value,
    hideTechnical: hideTechnical.value,
}));
const showComments = boolPreference(SHOW_COMMENTS_KEY);
const hideFileComments = boolPreference(HIDE_FILE_COMMENTS_KEY);
const diffLayout = enumPreference(DIFF_LAYOUT_KEY, [`split`, `unified`] as const, `split`);
const diffProseChoice = enumPreference(DIFF_PROSE_KEY, [`on`, `off`] as const, `off`);
const diffProse = computed<boolean>(() => diffProseChoice.value === `on`);
const diffDocument = enumPreference(DIFF_DOCUMENT_KEY, [`changes`, `text`, `sides`] as const, `changes`);
const diffOpen = enumPreference(DIFF_OPEN_KEY, [`top`, `imports`, `biggest`] as const, `imports`);
const markdownOutline = boolPreference(MARKDOWN_OUTLINE_KEY, true);
const homeArrange = enumPreference(HOME_ARRANGE_KEY, [`kind`, `date`] as const, `kind`);

// THE CHAT'S WIDTH WHILE ITS EDGE IS DRAGGED (SidePanel's seam, through <ResizeSeam>'s preview): drawn by the shell's
// grid straight from here, and read by nothing that renders, so a drag redraws no component and stores nothing, where
// writing `chatWidth` once a frame redrew the shell's whole rail and stored and broadcast every value it passed through.
// Cleared on release, when the width the pointer let go at is stored once.
const liveChatWidth = shallowRef<number | undefined>(undefined);

const previewChatWidth = (px: number | undefined): void => {
    liveChatWidth.value = px === undefined ? undefined : clampWidth(px);
};

// Clamped here too, since this arrives as a raw drag position rather than a stored string.
const setChatWidth = (px: number): void => {
    chatWidth.value = clampWidth(px);
};

const resetChatWidth = (): void => {
    setChatWidth(defaultChatWidth());
};

const setFloatingSideWidth = (px: number): void => {
    floatingSideWidth.value = clampFloatingSideWidth(px);
};

const setSidebarWidth = (px: number): void => {
    sidebarWidth.value = clampSidebarWidth(px);
};

const resetSidebarWidth = (): void => {
    setSidebarWidth(defaultSidebarWidth());
};

const setReviewListWidth = (px: number): void => {
    reviewListWidth.value = clampReviewListWidth(px);
};

const resetReviewListWidth = (): void => {
    setReviewListWidth(defaultReviewListWidth());
};

// Clamped here since the seam reports a raw drag position, not a pre-clamped stored value.
const setSidePaneWidth = (px: number): void => {
    sidePaneWidth.value = clampSidePaneWidth(px);
};

const resetSidePaneWidth = (): void => {
    setSidePaneWidth(DEFAULT_SIDE_PANE_WIDTH);
};

const setBesideWidth = (px: number): void => {
    besideWidth.value = clampBesideWidth(px);
};

const setSidebarCollapsed = (collapsed: boolean): void => {
    sidebarCollapsed.value = collapsed;
};

const toggleSidebar = (): void => {
    setSidebarCollapsed(!sidebarCollapsed.value);
};

const setTerminalOpen = (open: boolean): void => {
    terminalOpen.value = open;
    writeWindowState(terminalOpenKey(activeSandboxId.value), open ? `1` : `0`);
};

const setSidebarPanel = (panel: SidebarPanel): void => {
    sidebarPanel.value = panel;
    // A deep link into changes/history must not land on a collapsed sidebar.
    if (panel !== `files`) {
        setSidebarCollapsed(false);
    }
};

const toggleShowIgnored = (): void => {
    showIgnored.value = !showIgnored.value;
};

const toggleHideTests = (): void => {
    hideTests.value = !hideTests.value;
};

const toggleHideTechnical = (): void => {
    hideTechnicalChoice.value = hideTechnical.value ? `off` : `on`;
};

const toggleShowComments = (): void => {
    showComments.value = !showComments.value;
};

const toggleHideFileComments = (): void => {
    hideFileComments.value = !hideFileComments.value;
};

const setDiffLayout = (value: DiffLayout): void => {
    diffLayout.value = value;
};

const setDiffProse = (on: boolean): void => {
    diffProseChoice.value = on ? `on` : `off`;
};

const setDiffDocument = (value: DiffDocument): void => {
    diffDocument.value = value;
};

const setDiffOpen = (value: DiffOpen): void => {
    diffOpen.value = value;
};

const toggleMarkdownOutline = (): void => {
    markdownOutline.value = !markdownOutline.value;
};

export function useLayout() {
    return {
        chatWidth,
        chatFitWidth,
        liveChatWidth: readonly(liveChatWidth),
        floatingSideWidth,
        sidebarWidth,
        reviewListWidth,
        sidePaneWidth,
        besideWidth,
        sidebarCollapsed,
        terminalOpen,
        sidebarPanel,
        showIgnored,
        hideTests,
        hideTechnical,
        explorerFilters,
        showComments,
        hideFileComments,
        diffLayout,
        diffProse,
        diffDocument,
        diffOpen,
        markdownOutline,
        homeArrange,
        setChatWidth,
        resetChatWidth,
        previewChatWidth,
        setFloatingSideWidth,
        setSidebarWidth,
        resetSidebarWidth,
        setReviewListWidth,
        resetReviewListWidth,
        setSidePaneWidth,
        resetSidePaneWidth,
        setBesideWidth,
        setSidebarCollapsed,
        toggleSidebar,
        setTerminalOpen,
        setSidebarPanel,
        toggleShowIgnored,
        toggleHideTests,
        toggleHideTechnical,
        toggleShowComments,
        toggleHideFileComments,
        setDiffLayout,
        setDiffProse,
        setDiffDocument,
        setDiffOpen,
        toggleMarkdownOutline,
    };
}
