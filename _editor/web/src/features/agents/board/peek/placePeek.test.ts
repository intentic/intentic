import { type Box, PEEK_GAP, placePeek } from "./placePeek";

const box = (left: number, top: number, width: number, height: number): Box => ({ left, top, right: left + width, bottom: top + height });
const view = { width: 1500, height: 900 };
const size = { width: 320, height: 400 };
// Three lanes of a board with the chat to its right.
const board = box(60, 40, 960, 860);

it.each<[string, Box, { readonly left?: number; readonly top?: number }]>([
    [`right of a card with room there, level with its top`, box(90, 100, 300, 90), { left: 390 + PEEK_GAP, top: 100 }],
    [`left of a card in the last lane, over the lane before it and not over the chat`, box(720, 100, 280, 90), { left: 720 - PEEK_GAP - 320, top: 100 }],
    [`whole at the window's foot`, box(90, 800, 300, 90), { left: 390 + PEEK_GAP, top: 900 - 8 - 400 }],
    [`level with the part in sight of a card scrolled half out`, box(90, -20, 300, 90), { left: 390 + PEEK_GAP, top: 40 }],
])(`stands %s`, (_where, card, at) => {
    expect(placePeek({ card, board, size, view })).toMatchObject(at);
});

it(`goes past a board that leaves no room beside its card, before it covers the card`, () => {
    const stacked = box(60, 40, 560, 860);
    const wide = box(78, 100, 524, 90);
    expect(placePeek({ card: wide, board: stacked, size, view })).toMatchObject({ left: 602 + PEEK_GAP, top: 100 });
    // A window with no room either gets it under the card.
    const { top } = placePeek({ card: wide, board: stacked, size, view: { width: 640, height: 900 } });
    expect(top).toBe(190 + PEEK_GAP);
});
