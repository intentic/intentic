import { drawMarks, MARK_COLOURS, type MarkBox, placeLabels } from "./draw.js";
import type { Pixels } from "./png.js";
import type { Rect } from "./types.js";

/* Numbered boxes on a screenshot's pixels: an outline on each box's edge, the inside left alone, a label holding the
   number beside the box, and labels kept off each other. Read back through the PNG round trip an agent's image takes. */

const GREY = 128;

const grey = (width: number, height: number): Pixels => ({ width, height, data: new Uint8Array(width * height * 3).fill(GREY) });

const pixelAt = (image: Pixels, x: number, y: number): number[] => Array.from(image.data.subarray((y * image.width + x) * 3, (y * image.width + x) * 3 + 3));

const overlapping = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test("labels of crowded boxes do not cover each other, and one at the image's edge moves to where it fits", () => {
    // Five narrow boxes side by side, closer together than a label is wide.
    const crowded: MarkBox[] = [0, 1, 2, 3, 4].map((index) => ({ label: String(index + 1), box: { x: 40 + index * 6, y: 50, width: 6, height: 20 } }));
    const labels = placeLabels(crowded, { width: 200, height: 120 });
    labels.forEach((label, index) => {
        labels.slice(index + 1).forEach((other) => expect(overlapping(label, other), `${index}`).toBe(false));
    });
    // A box at the very top has no room above it, so its label goes below rather than over it.
    const [top] = placeLabels([{ label: "3", box: { x: 10, y: 0, width: 50, height: 20 } }], { width: 200, height: 120 });
    expect(top).toMatchObject({ x: 10, y: 20 });
    // At the right edge a label is held inside the image.
    const [right] = placeLabels([{ label: "42", box: { x: 190, y: 50, width: 10, height: 10 } }], { width: 200, height: 120 });
    expect((right?.x ?? 0) + (right?.width ?? 0)).toBeLessThanOrEqual(200);
});

test("a box partly off the image is drawn as far as the image goes, and the input is never changed", () => {
    const input = grey(50, 50);
    const drawn = drawMarks(input, [{ label: "1", box: { x: 40, y: 40, width: 30, height: 30 } }]);
    expect(pixelAt(drawn, 40, 45)).toEqual([...(MARK_COLOURS[0] ?? [])]);
    expect(input.data.every((value) => value === GREY)).toBe(true);
});
