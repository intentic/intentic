import { type Box, PEEK_GAP, placePeek } from "./placePeek";

const box = (left: number, top: number, width: number, height: number): Box => ({ left, top, right: left + width, bottom: top + height });
const view = { width: 1500, height: 900 };
const size = { width: 280, height: 100 };
const card = box(90, 300, 320, 100);
const circle = box(104, 314, 22, 22);

it(`stands over the card, flush with the end its circle is at`, () => {
    const at = { about: card, spot: circle, side: `top`, bar: undefined, size, view } as const;
    expect(placePeek(at)).toMatchObject({ side: `top`, left: 90, top: 300 - PEEK_GAP - 100 });
    // A tray's row is pointed at by its standing, at its other end.
    expect(placePeek({ ...at, spot: box(360, 310, 40, 14) })).toMatchObject({ left: 410 - 280 });
});

it(`clears the hover bar only where it reaches it`, () => {
    const at = { about: card, spot: circle, side: `top`, view } as const;
    const bar = box(200, 286, 198, 32);
    expect(placePeek({ ...at, bar, size }).top).toBe(286 - PEEK_GAP - 100);
    expect(placePeek({ ...at, bar, size: { width: 100, height: 36 } }).top).toBe(300 - PEEK_GAP - 36);
});

it(`goes to the other side of a card with no room over it, and never over the card`, () => {
    const first = box(90, 60, 320, 100);
    expect(placePeek({ about: first, spot: box(104, 74, 22, 22), side: `top`, bar: box(200, 46, 198, 32), size, view })).toMatchObject({ side: `bottom`, left: 90, top: 160 + PEEK_GAP });
});
