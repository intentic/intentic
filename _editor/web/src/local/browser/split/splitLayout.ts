import type { LocalBrowserPointer, LocalBrowserSide, LocalBrowserTab } from "../../../app/environments/localHost";

/* TABS SIDE BY SIDE (2026-12-26): two or three of them share the place of one, each in a pane of its own, and stand on the
   strip as one. Columns alone, never one over another. The app lays the pages and this page draws what is round them, each by
   itself, so both reckon with the same sum: what the gaps leave of the width, shared by each one's part
   (the app's browser/stage.rs). Pure. */

/** What stands between two panes, which is where they are dragged by. */
export const SPLIT_GAP = 8;
const MOST_PANES = 3;
/** No pane is made narrower than this: under it most sites are cut off rather than smaller. */
const LEAST_PANE = 320;
/** This near to equal, equal is what is meant. */
const SNAPS = 10;

export interface PaneBox {
    /** From the left edge of what they share. */
    readonly left: number;
    readonly width: number;
}

type Shared = Pick<LocalBrowserTab, `id` | `split` | `share`>;

/** What is on screen while tab `active` is in front: the tabs of its split, left to right, or that one alone. */
export const inFront = <Tab extends Shared>(tabs: readonly Tab[], active: number | null | undefined): readonly Tab[] => {
    const front = tabs.find((tab) => tab.id === active);
    if (front === undefined) {
        return [];
    }
    return front.split === undefined ? [front] : tabs.filter((tab) => tab.split === front.split);
};

export const paneBoxes = (width: number, shares: readonly number[]): readonly PaneBox[] => {
    const room = Math.max(0, width - SPLIT_GAP * (shares.length - 1));
    const whole = shares.reduce((sum, share) => sum + share, 0);
    let left = 0;
    return shares.map((share) => {
        const box = { left, width: whole === 0 ? 0 : (room * share) / whole };
        left += box.width + SPLIT_GAP;
        return box;
    });
};

/** The same places as a page is styled with, whatever width they come to share. */
export const paneStyles = (shares: readonly number[]): readonly { readonly left: string; readonly width: string }[] => {
    const room = `(100% - ${SPLIT_GAP * (shares.length - 1)}px)`;
    const whole = shares.reduce((sum, share) => sum + share, 0);
    let before = 0;
    return shares.map((share, at) => {
        const style = { left: `calc(${room} * ${before / whole} + ${SPLIT_GAP * at}px)`, width: `calc(${room} * ${share / whole})` };
        before += share;
        return style;
    });
};

/** Whether `count` tabs can stand side by side in `width`. */
export const hasRoomFor = (count: number, width: number): boolean => count <= MOST_PANES && (width - SPLIT_GAP * (count - 1)) / count >= LEAST_PANE;

/** How far the divider after a pane goes, by that pane's width, of what it and the one after it have `between` them. */
export const reachOf = (between: number): { readonly min: number; readonly max: number } => {
    const min = Math.min(LEAST_PANE, between / 2);
    return { min, max: between - min };
};

/** Which of two panes a divider is let go to put away, dragged to where the first would be `wanted` wide of what they have
 *  `between` them: halfway from where it stops to the window's side, as a hand that means it goes on past. */
export const pushedOff = (between: number, wanted: number): LocalBrowserSide | undefined => {
    const away = reachOf(between).min / 2;
    return wanted < away ? `left` : wanted > between - away ? `right` : undefined;
};

/** The shares once pane `at` is `wanted` wide, taken from or given to the one after it; the others keep theirs. */
export const sharesOnceAt = (boxes: readonly PaneBox[], shares: readonly number[], at: number, wanted: number): readonly number[] => {
    const between = (boxes[at]?.width ?? 0) + (boxes[at + 1]?.width ?? 0);
    const held = (shares[at] ?? 1) + (shares[at + 1] ?? 1);
    if (between === 0) {
        return shares;
    }
    const { min, max } = reachOf(between);
    const kept = Math.min(max, Math.max(min, wanted));
    const own = Math.abs(kept - between / 2) <= SNAPS ? held / 2 : (held * kept) / between;
    return shares.map((share, index) => (index === at ? own : index === at + 1 ? held - own : share));
};

/** Whether the parts in `one` and in `other` come to the same widths. */
export const isSameSplit = (one: readonly number[], other: readonly number[]): boolean => {
    const [of, to] = [one, other].map((shares) => shares.reduce((sum, share) => sum + share, 0));
    return one.length === other.length && one.every((share, at) => Math.abs(share / (of ?? 1) - (other[at] ?? 0) / (to ?? 1)) < 0.0005);
};

const halfOf = ({ left, width }: PaneBox, side: LocalBrowserSide): PaneBox => ({ left: side === `left` ? left : left + width / 2, width: width / 2 });

/** Where a tab let go over the page goes: to that side of tab `by`. */
export interface Landing {
    readonly by: number;
    readonly side: LocalBrowserSide;
    /** The half of that pane it is shown in. */
    readonly box: PaneBox;
}

/** Where tab `id` lands, held `x` along what `panes` share, which is `width` wide; none where it would change nothing, or there
 *  is no room for one more. */
export const landingOf = (id: number, x: number, width: number, panes: readonly Shared[]): Landing | undefined => {
    const boxes = paneBoxes(
        width,
        panes.map(({ share }) => share ?? 1),
    );
    const from = panes.findIndex((pane) => pane.id === id);
    // Half way over a gap it is the next one's.
    const over = boxes.findIndex((box) => x < box.left + box.width + SPLIT_GAP / 2);
    const at = over === -1 ? boxes.length - 1 : over;
    const [box, by] = [boxes[at], panes[at]?.id];
    if (x < 0 || x > width || box === undefined || by === undefined || by === id || (from === -1 && !hasRoomFor(panes.length + 1, width))) {
        return undefined;
    }
    const side = x < box.left + box.width / 2 ? `left` : `right`;
    if (from !== -1 && from === (side === `left` ? at - 1 : at + 1)) {
        return undefined;
    }
    return { by, side, box: halfOf(box, side) };
};

/** Of two tabs to come side by side, the one that is not among `panes`, and the half of the other's it would have; none while
 *  neither is in front. */
export const comingOf = (
    { id, by, side }: { readonly id: number; readonly by: number; readonly side: LocalBrowserSide },
    boxes: readonly PaneBox[],
    panes: readonly Shared[],
): { readonly comes: `id` | `by`; readonly box: PaneBox } | undefined => {
    const boxOf = (tab: number): PaneBox | undefined => boxes[panes.findIndex((pane) => pane.id === tab)];
    const [there, own] = [boxOf(by), boxOf(id)];
    if (there !== undefined) {
        return { comes: `id`, box: halfOf(there, side) };
    }
    return own === undefined ? undefined : { comes: `by`, box: halfOf(own, side === `left` ? `right` : `left`) };
};

/** Where what is opened beside tab `by` comes, of `panes` that share `width`; none where there is no room for one more. */
export const besideOf = (by: number, width: number, panes: readonly Shared[]): Landing | undefined => {
    const boxes = paneBoxes(
        width,
        panes.map(({ share }) => share ?? 1),
    );
    const box = boxes[panes.findIndex((pane) => pane.id === by)];
    return box === undefined || !hasRoomFor(panes.length + 1, width) ? undefined : { by, side: `right`, box: halfOf(box, `right`) };
};

/** Whether a pointer is past the edges of the window it was pressed in. */
export const isOutside = ({ x, y, tall, viewport }: LocalBrowserPointer & { readonly tall: number }): boolean =>
    x < 0 || y < 0 || x > viewport || y > tall;
