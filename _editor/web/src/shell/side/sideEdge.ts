import { computed, type Ref } from "vue";
import { chatFills, setChatFilled, setChatTucked } from "../../models/conversations/panel/chatPanelLayout";
import { setSplit, setTucked } from "../../workbench/side/sideTabs";
import { toAppPx, toScreenPx } from "../../workbench/window/uiScale";
import {
    defaultBesideWidth,
    defaultChatWidth,
    defaultFloatingSideWidth,
    maxChatWidth,
    maxFloatingSideWidth,
    MIN_CHAT_WIDTH,
    MIN_PANE_PX,
    roomBesideChat,
    roomBesideRail,
    useLayout,
} from "../../workbench/window/useLayout";
import { TUCK_BELOW_PX, TUCKED_STRIP_PX } from "./sideLayout";

// THE SIDE PANEL'S LEFT EDGE (SidePanel.vue): what dragging it does, for each arrangement the panel stands in. The panel
// decides the arrangement and draws the seam; this answers where the seam stands, how far it may go, and what a drag to
// a given place means: a width, a tuck, the middle filled, or the chat over the page.

/** What stands at the panel's edge, as the panel reads it. */
export interface PanelShape {
    // In a popped-out chat's window, which sizes its panel by itself.
    readonly floating: boolean;
    readonly beside: Readonly<Ref<boolean>>;
    readonly fills: Readonly<Ref<boolean>>;
    readonly tucked: Readonly<Ref<boolean>>;
    readonly tabsAlone: Readonly<Ref<boolean>>;
    readonly chatAlone: Readonly<Ref<boolean>>;
    readonly columnless: Readonly<Ref<boolean>>;
    readonly covers: Readonly<Ref<boolean>>;
}

const layout = useLayout();

// The seams speak pointer pixels; what is stored is app pixels. The panel's left edge sizes whatever stands there: the
// beside column when there is one, else the one column the panel is (the chat's, or a popped-out window's own). Beside the
// chat it runs from one section-pane's width to all of the middle: drawn into the section's floor, it snaps to filling;
// drawn past half its own floor, it tucks away into its strip, and drawn back out of the strip, it comes back. Both
// happen under the pointer, so a drag that went too far undoes itself on the way back.
const besideEdge = (px: number): void => {
    if (px < TUCK_BELOW_PX) {
        setTucked(true);
        return;
    }
    setTucked(false);
    const room = roomBesideChat();
    if (px > room - MIN_PANE_PX / 2) {
        // The drag here passed through the widest split, which would leave the section at its floor next time.
        layout.setBesideWidth(defaultBesideWidth());
        setSplit(false);
        return;
    }
    layout.setBesideWidth(px);
    setSplit(true);
};
// The tabs alone tuck the same way; their width is stored only for a column that stays.
const aloneEdge = (px: number): void => {
    if (px < TUCK_BELOW_PX) {
        setTucked(true);
        return;
    }
    setTucked(false);
    layout.setChatWidth(px);
};
// So does the chat alone, into its bookmark, the column going with it; drawn back out within the same drag, it comes back
// at the width the pointer let go at. Columnless, the seam stands on the window's edge, out of reach, till a column is back.
// The other way, the chat stops where the page keeps a pane (useLayout.ts `maxChatWidth`), and drawn on past half a pane
// more it covers the page, as what was opened beside it fills the middle; it keeps the width it had, to come back at.
const coversAt = (px: number): boolean => px > roomBesideRail() - MIN_PANE_PX / 2;
const chatEdge = (px: number): void => {
    if (px < TUCK_BELOW_PX) {
        setChatTucked(true);
        return;
    }
    setChatTucked(false);
    setChatFilled(coversAt(px));
    if (!coversAt(px)) {
        layout.setChatWidth(px);
    }
};

export const usePanelEdge = ({ floating, beside, fills, tucked, tabsAlone, chatAlone, columnless, covers }: PanelShape) => {
    // Where the edge stands, by what stands at it: covering the page, it is on the rail.
    const edgeAt = (): number => {
        if (columnless.value) {
            return 0;
        }
        if (covers.value) {
            return roomBesideRail();
        }
        if (tucked.value) {
            return TUCKED_STRIP_PX;
        }
        if (beside.value) {
            return fills.value ? roomBesideChat() : layout.besideWidth.value;
        }
        return floating ? layout.floatingSideWidth.value : layout.chatFitWidth.value;
    };
    const edgeSeam = computed<number>({
        get: () => toScreenPx(edgeAt()),
        set: (px) =>
            beside.value
                ? besideEdge(toAppPx(px))
                : floating
                  ? layout.setFloatingSideWidth(toAppPx(px))
                  : tabsAlone.value
                    ? aloneEdge(toAppPx(px))
                    : chatEdge(toAppPx(px)),
    });
    // Alone in the panel, the chat's edge is drawn live while dragged (useLayout's previewChatWidth, which only the shell's
    // grid reads) and stored once on release, so the drag moves the column and redraws nothing. Beside what was opened it
    // trades two widths and may snap that column to filling the middle, so there it moves the stored widths as it goes.
    // The tabs alone, or the chat alone, tuck while dragged too, drawing no width of their own meanwhile.
    // The chat alone covers the page while dragged past its floor, and gives it back on the way back, under the pointer too.
    const previewEdge = (px: number | undefined): void => {
        if (px !== undefined && (tabsAlone.value || chatAlone.value)) {
            const fold = tabsAlone.value ? setTucked : setChatTucked;
            if (toAppPx(px) < TUCK_BELOW_PX) {
                fold(true);
                layout.previewChatWidth(undefined);
                return;
            }
            fold(false);
            if (chatAlone.value) {
                setChatFilled(coversAt(toAppPx(px)));
                if (chatFills.value) {
                    layout.previewChatWidth(undefined);
                    return;
                }
            }
        }
        layout.previewChatWidth(px === undefined ? undefined : toAppPx(px));
    };
    const edgePreview = computed(() => (beside.value || floating ? undefined : previewEdge));
    // Down to the strip's own width wherever there are tabs to tuck: the seam reports how far past the floor it was drawn. The
    // chat alone goes as far as the rail the same way, past where the page keeps its pane, to cover it.
    const edgeBounds = computed(() =>
        beside.value
            ? { min: TUCKED_STRIP_PX, max: roomBesideChat(), reset: roomBesideChat() }
            : floating
              ? { min: MIN_CHAT_WIDTH, max: maxFloatingSideWidth(), reset: defaultFloatingSideWidth() }
              : { min: TUCKED_STRIP_PX, max: chatAlone.value ? roomBesideRail() : maxChatWidth(), reset: defaultChatWidth() },
    );

    return { edgeSeam, edgePreview, edgeBounds };
};
