import { placeAnchored, type Placement } from "@intentic/ui";

// WHERE THE PEEK STANDS: on the edge of what it is about, flush with the end the pointer is at, so it comes up where the
// reader is already looking and covers none of the card's own words. Over a card, since its circle is in its top corner;
// under a line of the card (a command), whose presses are beside it. Either goes to the other side in a window with no room.

export interface Box {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
}

interface Size {
    readonly width: number;
    readonly height: number;
}

export const PEEK_GAP = 6;
const EDGE = 8;

interface PeekPlace {
    // What it is about, and the spot on it that raised it.
    readonly about: Box;
    readonly spot: Box;
    readonly side: `top` | `bottom`;
    // The card's hover bar, riding over its top edge at the far end: cleared only by a panel wide enough to reach it.
    readonly bar: Box | undefined;
    readonly size: Size;
    readonly view: Size;
}

export const placePeek = ({ about, spot, side, bar, size, view }: PeekPlace): Placement => {
    const atEnd = spot.left + spot.right > about.left + about.right;
    const left = atEnd ? about.right - size.width : about.left;
    const reaches = bar !== undefined && left < bar.right && left + size.width > bar.left;
    const top = reaches ? Math.min(about.top, bar.top) : about.top;
    return placeAnchored({
        anchor: { left: about.left, top, width: about.right - about.left, height: about.bottom - top },
        box: size,
        view,
        side,
        cross: atEnd ? `end` : `start`,
        gap: PEEK_GAP,
        edge: EDGE,
    });
};
