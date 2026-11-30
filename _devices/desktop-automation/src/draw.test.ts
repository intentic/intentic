import { drawMarks, labelSize, MARK_COLOURS, type MarkBox, placeLabels } from "./draw.js";
import { decodePng, encodePng, type Pixels } from "./png.js";
import type { Rect } from "./types.js";

/* Numbered boxes on a screenshot's pixels: an outline on each box's edge, the inside left alone, a label holding the
   number beside the box, and labels kept off each other. Read back through the PNG round trip an agent's image takes. */

const GREY = 128;

const grey = (width: number, height: number): Pixels => ({ width, height, data: new Uint8Array(width * height * 3).fill(GREY) });

const pixelAt = (image: Pixels, x: number, y: number): number[] => Array.from(image.data.subarray((y * image.width + x) * 3, (y * image.width + x) * 3 + 3));

const roundTrip = (image: Pixels): Pixels => decodePng(encodePng(image));

const overlapping = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test("a box is outlined on its edges in its colour, with a white line inside, and its inside is left as it was", () => {
    const box = { x: 50, y: 40, width: 60, height: 30 };
    const drawn = roundTrip(drawMarks(grey(200, 120), [{ label: "7", box }]));
    const colour = [...(MARK_COLOURS[0] ?? [])];
    for (const [x, y] of [
        [50, 40],
        [51, 41],
        [109, 55],
        [108, 55],
        [80, 69],
        [50, 69],
    ] as const) {
        expect(pixelAt(drawn, x, y), `${x},${y}`).toEqual(colour);
    }
    expect(pixelAt(drawn, 52, 55)).toEqual([255, 255, 255]);
    expect(pixelAt(drawn, 107, 55)).toEqual([255, 255, 255]);
    expect(pixelAt(drawn, 80, 55)).toEqual([GREY, GREY, GREY]);
    expect(pixelAt(drawn, 53, 55)).toEqual([GREY, GREY, GREY]);
    // Just outside the box, away from the label, nothing was drawn.
    expect(pixelAt(drawn, 49, 55)).toEqual([GREY, GREY, GREY]);
    expect(pixelAt(drawn, 111, 55)).toEqual([GREY, GREY, GREY]);
    expect(pixelAt(drawn, 80, 71)).toEqual([GREY, GREY, GREY]);
});

test("a label sits on top of its box, filled in the box's colour, with the number in white", () => {
    const box = { x: 50, y: 40, width: 60, height: 30 };
    const [label] = placeLabels([{ label: "7", box }], { width: 200, height: 120 });
    expect(label).toEqual({ x: 50, y: 40 - labelSize("7").height, ...labelSize("7") });
    const drawn = roundTrip(drawMarks(grey(200, 120), [{ label: "7", box }]));
    const colour = [...(MARK_COLOURS[0] ?? [])];
    // The padding corner is the fill; the 7's top bar starts two pixels in.
    expect(pixelAt(drawn, 50, 26)).toEqual(colour);
    expect(pixelAt(drawn, 52, 28)).toEqual([255, 255, 255]);
    expect(pixelAt(drawn, 57, 28)).toEqual([255, 255, 255]);
    // The 7's stem is its middle column, so the left column under the bar is fill.
    expect(pixelAt(drawn, 52, 34)).toEqual(colour);
    expect(pixelAt(drawn, 54, 34)).toEqual([255, 255, 255]);
});

test("each mark takes the next colour, and a label grows with its number of digits", () => {
    const boxes: MarkBox[] = [0, 1, 2].map((index) => ({ label: String(index + 1), box: { x: 10 + index * 60, y: 50, width: 40, height: 20 } }));
    const drawn = drawMarks(grey(200, 120), boxes);
    expect(boxes.map(({ box }) => pixelAt(drawn, box.x, box.y + 10))).toEqual([0, 1, 2].map((index) => [...(MARK_COLOURS[index] ?? [])]));
    expect(labelSize("1")).toEqual({ width: 10, height: 14 });
    expect(labelSize("12")).toEqual({ width: 18, height: 14 });
    expect(labelSize("100")).toEqual({ width: 26, height: 14 });
});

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

test("every digit draws differently, so no two numbers read the same", () => {
    const patterns = Array.from({ length: 10 }, (_, digit) => {
        const drawn = drawMarks(grey(40, 40), [{ label: String(digit), box: { x: 5, y: 20, width: 20, height: 15 } }]);
        return Array.from(drawn.data).join(",");
    });
    expect(new Set(patterns).size).toBe(10);
});

test("a box partly off the image is drawn as far as the image goes, and the input is never changed", () => {
    const input = grey(50, 50);
    const drawn = drawMarks(input, [{ label: "1", box: { x: 40, y: 40, width: 30, height: 30 } }]);
    expect(pixelAt(drawn, 40, 45)).toEqual([...(MARK_COLOURS[0] ?? [])]);
    expect(input.data.every((value) => value === GREY)).toBe(true);
});
