import { boolPreference, definePreference } from "@intentic/ui/preference";
import { computed, shallowRef } from "vue";
import { isOwnSandbox } from "../../../app/environments/presence/ownSandbox";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { shownSideTabs } from "../../../workbench/side/sideViews";
import { foldPanel } from "../../../workbench/window/foldPanel";
import { chatFullSlot } from "../../../workbench/window/panelSlots";
import { reviewFocused } from "../../../workbench/window/reviewFocus";
import { MIN_CHAT_WIDTH, MIN_PANE_PX, roomBesideRail, STRIP_PX, useLayout, windowWidth } from "../../../workbench/window/useLayout";
import { useChatFloating } from "./chatFloating";

// WHERE THE CHAT IS DRAWN. It has one home: the side panel, at the right of every page of a sandbox. The only ways to put
// it out of the way are a window of its own (chatFloating.ts) and folding it into the bookmark on the window's edge
// (`chatTucked`), which keeps it mounted, so it comes back as it was left. Until 2026-11-23 it could also live behind a
// rail tile as a full-window /chat; the Agents board beside the docked chat replaced that page.
// - chatWide: on a wide surface (its own window, or Home's page, which lends it the whole area); panes and a run's
//   diagram have room there.
// - chatInSidePanel: the side panel holds the chat, not a window of its own.

const floating = useChatFloating();

export const chatWide = computed(() => floating.floats.value || chatFullSlot.value !== null);
export const chatInSidePanel = computed(() => !floating.floats.value);

// The reader's own choice, kept like its width; none until they fold the chat or open it.
const tuckChosen = definePreference<boolean | undefined>({
    key: `ui-chat-tucked`,
    read: (raw) => (raw === null ? undefined : raw === `1`),
    write: (tucked) => (tucked === undefined ? null : tucked ? `1` : `0`),
});
const { activeSandboxId } = useSandbox();
/**
 * Folded into the bookmark on the window's edge (shell/side/ChatTucked.vue). In the sandbox a PC with Intentic OS came with
 * it starts so (2026-12-27): its person asked for apps and files, and which AI plan they have is the chat's to ask, once they
 * open it.
 */
export const chatTucked = computed({
    get: () => tuckChosen.value ?? isOwnSandbox(activeSandboxId.value),
    set: (tucked) => {
        tuckChosen.value = tucked;
    },
});
export const setChatTucked = (tucked: boolean): void => {
    chatTucked.value = tucked;
};
/** The same by a press: it goes out by its edge, or comes in from it. */
export const toggleChatTucked = (): void => foldPanel(`chat`, () => setChatTucked(!chatTucked.value));

// THE CHAT OVER THE PAGE: drawn past where the page beside it keeps a pane (useLayout.ts `maxChatWidth`), the chat takes
// the whole room from the rail to the window's edge rather than leaving the page a sliver nobody can use. The page stays
// mounted under it, invisible and inert, and its spine stands where it was (shell/side/PageSpine.vue), naming it, until a
// press there, on its rail tile or on any link brings it back at the width the chat had before.
// Only the chat alone in the panel and standing open beside a page: with something opened beside it, that fills the middle
// instead (shell/side/sideLayout.ts `besideFills`); folded, in a window of its own, on Home's page (which lends it the
// whole area) or hidden for a focused review (reviewFocus.ts), it has no edge on the page.
const chatAloneOpen = computed(
    () => chatInSidePanel.value && !chatTucked.value && shownSideTabs.value.length === 0 && chatFullSlot.value === null && !reviewFocused.value,
);
// The reader drew the chat over the page (or asked for it by command): kept like its width.
const chatFilled = boolPreference(`ui-chat-filled`, false);
// A window too narrow to leave the page even half a pane beside the chat at its floor, where a drag would have covered it
// too: the chat covers the page by itself, and the window widening again undoes it, since nothing was stored. Between half
// a pane and a pane the page keeps what is left: half of a 1600px screen at the default text size is such a window.
const roomForBoth = computed(() => roomBesideRail(windowWidth.value) - MIN_CHAT_WIDTH >= MIN_PANE_PX / 2);
/** The chat covers the page this window shows beside it. */
export const chatFills = computed(() => chatAloneOpen.value && (chatFilled.value || !roomForBoth.value));
export const setChatFilled = (filled: boolean): void => {
    chatFilled.value = filled;
};
/**
 * The page back from under the chat, the chat at the width it had before. In a window with no room for both, the chat folds
 * into its bookmark instead, its composer in the quick bar: the page was asked for, and it is one or the other.
 */
export const showPage = (): void => {
    setChatFilled(false);
    if (!roomForBoth.value) {
        setChatTucked(true);
    }
};
export const toggleChatFills = (): void => {
    if (chatFills.value) {
        showPage();
        return;
    }
    setChatTucked(false);
    setChatFilled(true);
};
/** The chat's width on screen beside a page: all the room the rail and the page's spine leave while it covers the page. */
const { chatFitWidth } = useLayout();
export const chatShownWidth = computed(() => (chatFills.value ? roomBesideRail(windowWidth.value) - STRIP_PX : chatFitWidth.value));
/** A press that asks to see a chat's turns (a board card's, a run it follows): the chat comes back out of its bookmark. */
export const showChat = (): void => setChatTucked(false);
/**
 * This window draws the chat but no surface on it shows the panel: tucked into its bookmark, and not on Home's page, which
 * lends the chat its own. Only around a page of a sandbox (ShellDesktop.vue mounts the bar under `sandboxBeside`, as
 * PoppablePanels.vue draws the panel). The quick bar (ChatQuickBar.vue) then holds the chat's composer over the
 * page, so writing to the agent never costs the page its width. A chat in a window of its own is not parked: that window
 * is the chat, and a second composer here would only compete with it.
 */
export const chatParked = computed(() => floating.shows.value && chatInSidePanel.value && chatTucked.value && chatFullSlot.value === null);
/**
 * The chat stands open beside the page in this window: docked and not folded into its bookmark, or this window being the
 * chat's own, where the board stands beside it (shell/window/FloatingBoard.vue). Its header's + is then a press away, so the
 * board offers no New agent of its own (AgentsView.vue).
 */
export const chatOnScreen = computed(() => floating.here.value || (chatInSidePanel.value && !chatTucked.value));

// WHETHER THE CHAT'S OWN SIDE RAIL (its checklist, then Usage left) IS DRAWN IN THIS WINDOW, written by the panel
// (ChatPanel.vue `showsRail`). The Agents board puts Usage left in its own corner only while it is not (features/agents/fleet/Agents.vue),
// so the figures are on screen once, wherever there is room for them.
// what this window's one chat panel draws, published for a page beside it to read
export const chatRailDrawn = shallowRef(false);
/** The chat's side rail is on screen here: drawn, and not folded away with the chat into its bookmark. */
export const chatRailOnScreen = computed(() => chatRailDrawn.value && (floating.here.value || !chatTucked.value));

// Puts the chat in its own window, or brings it back. Every explicit control already routes through the surface's own
// toggle; nothing else to coordinate here.
export const toggleChatFloating = (): void => {
    floating.toggle();
};
