import { useHoverIntent } from "@intentic/ui";
import { computed, type ComputedRef, onScopeDispose, type Ref, shallowRef, watch } from "vue";
import { drawnSideTab, glancedSideTab, shownSideTabs } from "../../workbench/side/sideViews";
import { toScreenPx } from "../../workbench/window/uiScale";

// A GLANCE AT A TUCKED TAB: the pointer resting on its icon shows the tab itself in a card beside the icon, live, and
// nothing is opened by it. The tucked column is still mounted at its own width behind the panel's edge (SidePanel.vue), so
// the card holds that very column, scaled down: nothing framed in it is resized, moved or loaded again to be looked at.
// Its bar is cropped off, too small to read once scaled; the card names the tab in its own line.

// As the board's peek waits (features/agents/board/peek/boardPeek.ts), with a longer grace, to cross the gap to the card.
const DWELL = 220;
const GRACE = 180;
const WARM = 400;

// In app pixels, save the shares.
const GAP = 8;
const TITLE = 32;
const RADIUS = 8;
const MAX_WIDTH = 760;
// Of the room beside the icons and of the window's height: past this a look would cover the page like the column does.
const WIDTH_SHARE = 0.7;
const HEIGHT_SHARE = 0.75;
// The card's own line, inside which the column is laid.
const LINE = 1;

/** Everything measured, in screen pixels, `left` and `top` from the viewport's corner. */
export interface GlanceSpace {
    // The tucked column as it is laid out, before any scaling, and the bar at its top.
    readonly column: { readonly width: number; readonly height: number; readonly bar: number };
    // The corner both the card and the column are placed from; the column's right edge stands on it.
    readonly origin: { readonly left: number; readonly top: number };
    // The strip or bookmark the icons ride in, and the middle of the one looked at.
    readonly icons: { readonly left: number };
    readonly at: number;
    readonly windowHeight: number;
    readonly px: (appPx: number) => number;
}

export interface GlanceFrame {
    readonly card: { readonly left: number; readonly top: number; readonly width: number; readonly height: number; readonly title: number };
    readonly column: { readonly x: number; readonly y: number; readonly scale: number; readonly bar: number; readonly radius: number };
}

export const glanceFrame = ({ column, origin, icons, at, windowHeight, px }: GlanceSpace): GlanceFrame => {
    const gap = px(GAP);
    const title = px(TITLE);
    const body = Math.max(1, column.height - column.bar);
    const roomAcross = Math.min(px(MAX_WIDTH), (icons.left - gap * 2) * WIDTH_SHARE);
    // Never larger than the column is: a narrow one is shown as it is.
    const scale = Math.min(1, roomAcross / Math.max(1, column.width), (windowHeight * HEIGHT_SHARE) / body);
    const width = column.width * scale + LINE * 2;
    const height = title + body * scale + LINE * 2;
    const right = icons.left - gap;
    // Level with its icon, kept whole in the window.
    const top = Math.max(gap, Math.min(at - height / 2, windowHeight - gap - height));
    return {
        card: { left: right - width - origin.left, top: top - origin.top, width, height, title },
        column: {
            x: right - LINE - origin.left,
            y: top + LINE + title - origin.top - column.bar * scale,
            scale,
            bar: column.bar,
            radius: (px(RADIUS) - LINE) / scale,
        },
    };
};

export interface SideGlance {
    /** Where the card and the column in it stand, while a tab is looked at. */
    readonly frame: ComputedRef<GlanceFrame | undefined>;
    /** The pointer came to rest on a tab's icon, or (`now`) the arrow keys landed on it. */
    readonly look: (id: string, icon: HTMLElement, now: boolean) => void;
    /** The pointer reached the card itself. */
    readonly stay: () => void;
    readonly leave: () => void;
    /** Over at once: the tab was pressed, closed or right-clicked. */
    readonly end: () => void;
}

export const useSideGlance = (root: Readonly<Ref<HTMLElement | undefined>>, tucked: Readonly<Ref<boolean>>): SideGlance => {
    const hover = useHoverIntent({ open: DWELL, close: GRACE, warm: WARM });
    const placed = shallowRef<GlanceFrame>();

    const clear = (): void => {
        glancedSideTab.value = undefined;
        placed.value = undefined;
    };
    const end = (): void => hover.hide(clear);

    const place = (icon: HTMLElement): GlanceFrame | undefined => {
        const panel = root.value;
        const column = panel?.querySelector<HTMLElement>(`:scope > .side-tabs`);
        const icons = icon.closest(`.side-bookmark, .side-tucked`);
        if (panel === undefined || !column || icons === null) {
            return undefined;
        }
        const box = panel.getBoundingClientRect();
        const pressed = icon.getBoundingClientRect();
        return glanceFrame({
            // Laid-out sizes, which the scale of a glance already up does not change.
            column: {
                width: column.offsetWidth,
                height: column.offsetHeight,
                bar: column.querySelector<HTMLElement>(`:scope > .view-header`)?.offsetHeight ?? 0,
            },
            origin: { left: box.left + panel.clientLeft, top: box.top + panel.clientTop },
            icons: icons.getBoundingClientRect(),
            at: pressed.top + pressed.height / 2,
            windowHeight: window.innerHeight,
            px: toScreenPx,
        });
    };

    const look = (id: string, icon: HTMLElement, now: boolean): void => {
        const show = (): void => {
            // The icon may have gone while the pointer waited: its tab closed, or the column came back.
            placed.value = tucked.value && icon.isConnected ? place(icon) : undefined;
            glancedSideTab.value = placed.value === undefined ? undefined : id;
        };
        if (now) {
            hover.show(show);
        } else {
            hover.enter(show);
        }
    };

    // Whatever takes the column out of its strip, or the tab out of the column, ends the look: its icon goes without the
    // pointer ever leaving it.
    watch([tucked, shownSideTabs], ([now, tabs]) => {
        if (glancedSideTab.value !== undefined && (!now || !tabs.some((tab) => tab.id === glancedSideTab.value))) {
            end();
        }
    });
    onScopeDispose(clear);

    return {
        frame: computed(() =>
            tucked.value && glancedSideTab.value !== undefined && drawnSideTab.value === glancedSideTab.value ? placed.value : undefined,
        ),
        look,
        stay: hover.cancel,
        leave: () => hover.leave(clear),
        end,
    };
};
