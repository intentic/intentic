import type { Pixels } from "./png.js";
import type { Rect } from "./types.js";

/* Numbered boxes drawn onto a screenshot's pixels, so an agent can name what it sees by number (a set-of-marks
   screenshot): an outline around each control and a small label holding its number. Pure TypeScript over the RGB
   buffer png.ts decodes, with a built-in bitmap font, because this package ships inside a single-file binary that no
   native image or font library loads into. Everything is in the pixels of the image as the agent is shown it, so it is
   drawn after the frame was cut and shrunk, never before. */

export interface MarkBox {
    // The text of the label: the mark's number.
    readonly label: string;
    // Where the control falls, in the image's own pixels.
    readonly box: Rect;
}

type Colour = readonly [number, number, number];

// Saturated and dark enough that white digits read on every one, cycled by mark so neighbours differ.
export const MARK_COLOURS: readonly Colour[] = [
    [220, 20, 60],
    [0, 90, 220],
    [190, 0, 170],
    [0, 135, 60],
    [205, 85, 0],
    [110, 40, 200],
];

const WHITE: Colour = [255, 255, 255];

export const markColour = (index: number): Colour => MARK_COLOURS[index % MARK_COLOURS.length] ?? WHITE;

// Digits 3 wide and 5 tall, one row per number, the leftmost column in the highest of three bits.
const GLYPHS = new Map<string, readonly number[]>([
    ["0", [0b111, 0b101, 0b101, 0b101, 0b111]],
    ["1", [0b010, 0b110, 0b010, 0b010, 0b111]],
    ["2", [0b111, 0b001, 0b111, 0b100, 0b111]],
    ["3", [0b111, 0b001, 0b011, 0b001, 0b111]],
    ["4", [0b101, 0b101, 0b111, 0b001, 0b001]],
    ["5", [0b111, 0b100, 0b111, 0b001, 0b111]],
    ["6", [0b111, 0b100, 0b111, 0b101, 0b111]],
    ["7", [0b111, 0b001, 0b010, 0b010, 0b010]],
    ["8", [0b111, 0b101, 0b111, 0b101, 0b111]],
    ["9", [0b111, 0b101, 0b111, 0b001, 0b111]],
]);

const GLYPH_WIDTH = 3;
const GLYPH_HEIGHT = 5;
// Each font pixel is drawn as a SCALE×SCALE block: 6×10 digits, which read at a glance without hiding small controls.
const SCALE = 2;
// Between two digits, and around the digits inside the label.
const SPACING = SCALE;
const PADDING = 2;
// The coloured outline, and the white line inside it that keeps a box visible on a background of its own colour.
const OUTLINE = 2;
const HALO = 1;
// Below this a box is too small to give up a pixel inside it to the halo.
const HALO_MIN = 12;

export const labelSize = (label: string) => ({
    width: label.length * GLYPH_WIDTH * SCALE + Math.max(0, label.length - 1) * SPACING + 2 * PADDING,
    height: GLYPH_HEIGHT * SCALE + 2 * PADDING,
});

const overlap = (a: Rect, b: Rect): number => {
    const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
    return width > 0 && height > 0 ? width * height : 0;
};

// Where a label may go around its box, best first: outside above or below, so the control itself stays readable,
// then beside it, then inside its corners.
const spots = (box: Rect, width: number, height: number): readonly { x: number; y: number }[] => [
    { x: box.x, y: box.y - height },
    { x: box.x, y: box.y + box.height },
    { x: box.x + box.width - width, y: box.y - height },
    { x: box.x + box.width - width, y: box.y + box.height },
    { x: box.x - width, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x, y: box.y },
    { x: box.x + box.width - width, y: box.y + box.height - height },
];

/* Each mark's label, placed so labels do not cover each other where any spot avoids it: the first spot around the box
   that lies wholly in the image and is clear of the labels already placed, else the clear spot that had to be pushed
   into the image, else the one covering the least. Placed in mark order, so the first marks get the best spots. */
export const placeLabels = (marks: readonly MarkBox[], image: { readonly width: number; readonly height: number }): Rect[] => {
    const placed: Rect[] = [];
    for (const mark of marks) {
        const { width, height } = labelSize(mark.label);
        const candidates = spots(mark.box, width, height);
        let bestRect: Rect | undefined;
        let bestHasOverlap = 2;
        let bestPushed = 2;
        let bestCovered = Number.POSITIVE_INFINITY;
        for (let index = 0; index < candidates.length; index += 1) {
            const spot = candidates[index]!;
            const x = Math.max(0, Math.min(image.width - width, spot.x));
            const y = Math.max(0, Math.min(image.height - height, spot.y));
            const rect: Rect = { x, y, width, height };
            let covered = 0;
            for (let j = 0; j < placed.length; j += 1) {
                covered += overlap(rect, placed[j]!);
            }
            const hasOverlap = covered > 0 ? 1 : 0;
            const pushed = x === spot.x && y === spot.y ? 0 : 1;
            if (hasOverlap === 0 && pushed === 0) {
                bestRect = rect;
                break;
            }
            if (
                hasOverlap < bestHasOverlap ||
                (hasOverlap === bestHasOverlap && (pushed < bestPushed || (pushed === bestPushed && covered < bestCovered)))
            ) {
                bestRect = rect;
                bestHasOverlap = hasOverlap;
                bestPushed = pushed;
                bestCovered = covered;
            }
        }
        placed.push(bestRect ?? { x: 0, y: 0, width, height });
    }
    return placed;
};

// Writes one colour over a rectangle, clipped to the image.
const fill = (out: Pixels, rect: Rect, colour: Colour): void => {
    const left = Math.max(0, Math.floor(rect.x));
    const top = Math.max(0, Math.floor(rect.y));
    const right = Math.min(out.width, Math.floor(rect.x + rect.width));
    const bottom = Math.min(out.height, Math.floor(rect.y + rect.height));
    const [r, g, b] = colour;
    const data = out.data;
    const rowStride = out.width * 3;
    for (let y = top; y < bottom; y += 1) {
        let at = y * rowStride + left * 3;
        const end = y * rowStride + right * 3;
        for (; at < end; at += 3) {
            data[at] = r;
            data[at + 1] = g;
            data[at + 2] = b;
        }
    }
};

// An outline `thickness` pixels wide, drawn inward from the rectangle's edge.
const outline = (out: Pixels, rect: Rect, thickness: number, colour: Colour): void => {
    const across = Math.min(thickness, Math.ceil(rect.width / 2));
    const down = Math.min(thickness, Math.ceil(rect.height / 2));
    fill(out, { x: rect.x, y: rect.y, width: rect.width, height: down }, colour);
    fill(out, { x: rect.x, y: rect.y + rect.height - down, width: rect.width, height: down }, colour);
    fill(out, { x: rect.x, y: rect.y, width: across, height: rect.height }, colour);
    fill(out, { x: rect.x + rect.width - across, y: rect.y, width: across, height: rect.height }, colour);
};

const inset = (rect: Rect, by: number): Rect => ({ x: rect.x + by, y: rect.y + by, width: rect.width - 2 * by, height: rect.height - 2 * by });

const text = (out: Pixels, label: string, at: Rect): void => {
    [...label].forEach((character, index) => {
        const rows = GLYPHS.get(character) ?? [];
        const left = at.x + PADDING + index * (GLYPH_WIDTH * SCALE + SPACING);
        rows.forEach((row, line) => {
            for (let column = 0; column < GLYPH_WIDTH; column++) {
                if ((row >> (GLYPH_WIDTH - 1 - column)) & 1) {
                    fill(out, { x: left + column * SCALE, y: at.y + PADDING + line * SCALE, width: SCALE, height: SCALE }, WHITE);
                }
            }
        });
    });
};

// A copy of `pixels` with every mark's outline, then every label over them all, so no outline crosses a number.
export const drawMarks = (pixels: Pixels, marks: readonly MarkBox[]): Pixels => {
    const out: Pixels = { width: pixels.width, height: pixels.height, data: new Uint8Array(pixels.data) };
    marks.forEach((mark, index) => {
        outline(out, mark.box, OUTLINE, markColour(index));
        if (mark.box.width >= HALO_MIN && mark.box.height >= HALO_MIN) {
            outline(out, inset(mark.box, OUTLINE), HALO, WHITE);
        }
    });
    placeLabels(marks, out).forEach((rect, index) => {
        const mark = marks[index];
        if (mark !== undefined) {
            fill(out, rect, markColour(index));
            text(out, mark.label, rect);
        }
    });
    return out;
};
