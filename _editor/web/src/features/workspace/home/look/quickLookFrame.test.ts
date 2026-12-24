// The quick look stands where it is largest, plainly larger than its tile, and never past the window's edge.
import { type AnchorRect, lookFrame, mediaCard, type MediaLimits, type Size } from "./quickLookFrame";

const VIEW = { width: 1600, height: 1000 };
const GAP = 12;
const EDGE = 8;

// A wide screenshot's card: no cap of its own but the room, a 55px header and a border either side.
const LIMITS: MediaLimits = { cap: { width: 1280, height: 10_000 }, chrome: { width: 2, height: 55 }, minWidth: 256 };
const screenshot = (room: Size): Size => mediaCard(room, 16 / 9, LIMITS);
const icon = (room: Size): Size => mediaCard(room, 1, { ...LIMITS, own: { width: 300, height: 300 } });

it.each([
    [{ width: 802, height: 2000 }, 2, LIMITS, { width: 800, height: 400 }, 802],
    // Never past the picture's own pixels, and wide enough for its header to be read over a thin one.
    [{ width: 1500, height: 900 }, 1, { ...LIMITS, own: { width: 64, height: 64 } }, { width: 64, height: 64 }, 256],
    // A shape not known yet.
    [{ width: 802, height: 2000 }, Number.NaN, LIMITS, { width: 800, height: 500 }, 802],
])(`draws a picture in %j of proportions %p`, (room, aspect, limits, media, width) => {
    const card = mediaCard(room, aspect, limits);
    expect([card.media, card.width, card.height]).toEqual([media, width, media.height + 55]);
});

it.each<[what: string, anchor: AnchorRect, size: (room: Size) => Size, side: string]>([
    [`its roomier side`, { left: 40, top: 300, width: 430, height: 270 }, screenshot, `right`],
    [`the left of a tile at the right of the window`, { left: 1100, top: 300, width: 430, height: 270 }, screenshot, `left`],
    [`a tile with no side worth standing on`, { left: 500, top: 250, width: 600, height: 500 }, screenshot, `over`],
    [`a tile at the bottom edge`, { left: 40, top: 900, width: 200, height: 90 }, screenshot, `right`],
    // No larger over the tile than beside it.
    [`the side of a tile whose picture is small`, { left: 600, top: 300, width: 400, height: 300 }, icon, `right`],
])(`stands at %s, inside the window`, (_, anchor, size, side) => {
    const frame = lookFrame({ anchor, view: VIEW, gap: GAP, edge: EDGE, size });
    expect<string>(frame.side).toBe(side);
    expect(frame.left).toBeGreaterThanOrEqual(EDGE);
    expect(frame.top).toBeGreaterThanOrEqual(EDGE);
    expect(frame.left + frame.width).toBeLessThanOrEqual(VIEW.width - EDGE);
    expect(frame.top + frame.height).toBeLessThanOrEqual(VIEW.height - EDGE);
    if (side === `right`) {
        expect(frame.left).toBe(anchor.left + anchor.width + GAP);
    } else if (side === `left`) {
        expect(frame.left + frame.width).toBe(anchor.left - GAP);
    } else {
        expect(frame.width).toBeGreaterThan(anchor.width * 1.5);
    }
});
