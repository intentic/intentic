import { placeAnchored, type Placement, type Side } from "@intentic/ui";

// WHERE THE PEEK STANDS: beside the card, level with its top, so the words are next to what they are about and no card of
// the lane being read goes under them. On the right where it fits, else on the left; within the board first, so a card of
// the last lane opens over the lane before it rather than over the chat, and past the board only where the board has no
// room on either side of the card. A window with room for neither gets it under the card.

export interface Box {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
}

export const PEEK_GAP = 10;
const EDGE = 8;

const sideIn = (area: Box, card: Box, width: number): Side | undefined => {
    const need = width + PEEK_GAP;
    if (area.right - card.right >= need) {
        return `right`;
    }
    return card.left - area.left >= need ? `left` : undefined;
};

export const placePeek = ({ card, board, size, view }: { readonly card: Box; readonly board: Box; readonly size: { readonly width: number; readonly height: number }; readonly view: { readonly width: number; readonly height: number } }): Placement => {
    // A card scrolled part way out of its lane is pointed at by the part in sight, so the peek is level with that.
    const top = Math.min(Math.max(card.top, board.top), card.bottom);
    const window = { left: EDGE, top: EDGE, right: view.width - EDGE, bottom: view.height - EDGE };
    return placeAnchored({
        anchor: { left: card.left, top, width: card.right - card.left, height: Math.max(0, card.bottom - top) },
        box: size,
        view,
        side: sideIn(board, card, size.width) ?? sideIn(window, card, size.width) ?? `bottom`,
        cross: `start`,
        gap: PEEK_GAP,
        edge: EDGE,
    });
};
