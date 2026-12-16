import { clampView, contentBounds, fillView, fitRect, halvingsFor, panBy, placement, snapView, wholeView, zoomAt, zoomLimits } from "./logoCrop";

/** A width×height RGBA picture painted `fill` everywhere and `ink` inside `rect`. */
const picture = (
    width: number,
    height: number,
    fill: readonly number[],
    ink: readonly number[],
    rect?: { x: number; y: number; width: number; height: number },
) => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const inside = rect !== undefined && x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
            data.set(inside ? ink : fill, (y * width + x) * 4);
        }
    }
    return { width, height, data };
};

describe(`contentBounds`, () => {
    it(`finds the mark on a transparent canvas, as an icon exported with room around it`, () => {
        const rect = { x: 22, y: 22, width: 56, height: 56 };
        expect(contentBounds(picture(100, 100, [0, 0, 0, 0], [30, 60, 90, 255], rect))).toEqual(rect);
    });

    it(`finds the mark on a solid border, ignoring noise close to the background colour`, () => {
        const pixels = picture(60, 40, [255, 255, 255, 255], [10, 10, 10, 255], { x: 10, y: 5, width: 30, height: 20 });
        // JPEG ringing a few levels off white, outside the mark.
        pixels.data.set([240, 245, 236, 255], (2 * 60 + 2) * 4);
        expect(contentBounds(pixels)).toEqual({ x: 10, y: 5, width: 30, height: 20 });
    });

    it(`leaves a picture running to its edges alone`, () => {
        const pixels = picture(20, 20, [255, 255, 255, 255], [0, 0, 0, 255]);
        pixels.data.set([0, 0, 0, 255], 0);
        expect(contentBounds(pixels)).toBeUndefined();
    });

    it(`leaves a blank picture, and one with nothing to trim, alone`, () => {
        expect(contentBounds(picture(10, 10, [0, 0, 0, 0], [0, 0, 0, 0]))).toBeUndefined();
        expect(contentBounds(picture(10, 10, [0, 0, 0, 0], [9, 9, 9, 255], { x: 0, y: 0, width: 10, height: 10 }))).toBeUndefined();
    });
});

describe(`the frame`, () => {
    const size = { width: 400, height: 200 };
    const frame = 200;

    it(`fits a rect whole and centred, the whole picture padded, and the fill cropped to the short side`, () => {
        expect(fitRect({ x: 100, y: 50, width: 50, height: 100 }, frame)).toEqual({ scale: 2, cx: 125, cy: 100 });
        expect(wholeView(size, frame)).toEqual({ scale: 0.5, cx: 200, cy: 100 });
        expect(fillView(size, frame)).toEqual({ scale: 1, cx: 200, cy: 100 });
    });

    it(`places the picture in any box the same way, so a preview shows exactly what is saved`, () => {
        const view = wholeView(size, frame);
        expect(placement(view, size, frame, frame)).toEqual({ x: 0, y: 50, width: 200, height: 100 });
        expect(placement(view, size, frame, 48)).toEqual({ x: 0, y: 12, width: 48, height: 24 });
    });

    it(`keeps the point under the pointer still while zooming`, () => {
        const view = { scale: 1, cx: 200, cy: 100 };
        const zoomed = zoomAt(view, 2, 50, -20);
        const under = (v: typeof view): [number, number] => [v.cx + 50 / v.scale, v.cy - 20 / v.scale];
        expect(under(zoomed)).toEqual(under(view));
    });

    it(`moves the picture with a drag and never loses it`, () => {
        expect(panBy({ scale: 2, cx: 100, cy: 100 }, 20, -10)).toEqual({ scale: 2, cx: 90, cy: 105 });
        const { min, max } = zoomLimits(size, frame);
        expect(clampView({ scale: 1_000, cx: -5, cy: 999 }, size, frame)).toEqual({ scale: max, cx: 0, cy: 200 });
        expect(clampView({ scale: 0, cx: 10, cy: 10 }, size, frame).scale).toBe(min);
    });

    it(`pulls a centre that comes close onto the nearest anchor, each axis on its own`, () => {
        const mark = { x: 210, y: 90 };
        const middle = { x: 200, y: 100 };
        // At 2 frame pixels per source pixel, 4 frame pixels of reach is 2 source pixels.
        expect(snapView({ scale: 2, cx: 211.5, cy: 140 }, [mark, middle], 4)).toEqual({ view: { scale: 2, cx: 210, cy: 140 }, x: true, y: false });
        expect(snapView({ scale: 2, cx: 120, cy: 98.5 }, [mark, middle], 4)).toEqual({ view: { scale: 2, cx: 120, cy: 100 }, x: false, y: true });
        // Both anchors within reach on both axes: the nearer wins on each.
        expect(snapView({ scale: 0.5, cx: 207, cy: 97 }, [mark, middle], 4)).toEqual({ view: { scale: 0.5, cx: 210, cy: 100 }, x: true, y: true });
        expect(snapView({ scale: 2, cx: 205, cy: 95 }, [mark, middle], 4)).toEqual({ view: { scale: 2, cx: 205, cy: 95 }, x: false, y: false });
    });

    it(`zooms out to half the whole picture and in past filling a tiny one`, () => {
        expect(zoomLimits(size, frame)).toEqual({ min: 0.25, max: frame / 16 });
        expect(zoomLimits({ width: 8, height: 4 }, frame).max).toBe(frame / 4);
    });
});

it(`shrinks a large picture in halving steps that end within one more halving of the saved size`, () => {
    expect(halvingsFor(4)).toBe(0);
    expect(halvingsFor(0.5)).toBe(0);
    // A 1024px icon's 560px mark saved at 256: halved once to 512, then drawn at 256/560 of the source.
    expect(halvingsFor(256 / 560)).toBe(1);
    expect(halvingsFor(256 / 6000)).toBe(4);
    for (const scale of [0.9, 0.3, 0.07, 0.001]) {
        const left = scale * 2 ** halvingsFor(scale);
        expect(left).toBeGreaterThanOrEqual(0.5);
        expect(left).toBeLessThanOrEqual(1);
    }
});
