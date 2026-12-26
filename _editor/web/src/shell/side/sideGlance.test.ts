import { type GlanceSpace, glanceFrame } from "./sideGlance";

// A window 1000 by 800 whose icons stand at 700, the panel's corner with them.
const space = (over: Partial<GlanceSpace> = {}): GlanceSpace => ({
    column: { width: 1000, height: 840, bar: 40 },
    origin: { left: 700, top: 0 },
    icons: { left: 700 },
    at: 400,
    windowHeight: 800,
    px: (appPx) => appPx,
    ...over,
});

it(`scales the column into its share of the room beside the icons, laid exactly in the card under its title`, () => {
    const { card, column } = glanceFrame(space());

    expect(card.width).toBeLessThan(700 * 0.75);
    expect(column.scale).toBeCloseTo((card.width - 2) / 1000);
    // The column hangs from its top right corner, its cropped bar reaching up behind the title.
    expect(column.x).toBeCloseTo(card.left + card.width - 1);
    expect(column.y + column.bar * column.scale).toBeCloseTo(card.top + 1 + card.title);
    expect(card.height).toBeCloseTo(card.title + 800 * column.scale + 2);
    // Clear of the icons.
    expect(card.left + card.width).toBeLessThan(0);
});

it(`never enlarges a narrow column`, () => {
    expect(glanceFrame(space({ column: { width: 300, height: 400, bar: 40 } })).column.scale).toBe(1);
});

it(`stays whole in the window beside an icon at its top or bottom`, () => {
    const top = glanceFrame(space({ at: 10 })).card;
    expect(top.top).toBeGreaterThan(0);
    const bottom = glanceFrame(space({ at: 790 })).card;
    expect(bottom.top + bottom.height).toBeLessThan(800);
});
