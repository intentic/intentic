// Point mode's three spaces: the page's CSS px, the picture's own pixels, the stage's CSS px. A wrong step draws the box
// beside the element, or crops the still around the wrong part of the page, and nothing errors.
import { cropAround, CROP_MARGIN, CROP_MIN, dragged, onStage, pictureAt, pictureNear, spanOf, toPage, toPicture, withinStill } from "./pointGeometry";

// A 2× display: the picture is 2560 × 1600 of a 1280 × 800 viewport.
const VIEWPORT = { width: 1280, height: 800 };
const PICTURE = { width: 2560, height: 1600 };

describe(`toPicture and toPage`, () => {
    it(`scales a box the page reported onto the picture, and back`, () => {
        const box = { x: 100, y: 50, width: 200, height: 40 };
        expect(toPicture(box, VIEWPORT, PICTURE)).toEqual({ x: 200, y: 100, width: 400, height: 80 });
        expect(toPage({ x: 200, y: 100, width: 400, height: 80 }, PICTURE, VIEWPORT)).toEqual(box);
    });

    it(`says nothing while a size is not known`, () => {
        expect(toPicture({ x: 1, y: 1, width: 1, height: 1 }, { width: 0, height: 0 }, PICTURE)).toBeUndefined();
        expect(toPicture({ x: 1, y: 1, width: 1, height: 1 }, VIEWPORT, { width: 0, height: 800 })).toBeUndefined();
    });
});

describe(`pictureAt and onStage`, () => {
    // The picture's element: 1280 × 1000 CSS px at (40, 60), so a 2560 × 1600 picture paints at half scale, letterboxed
    // 100 px top and bottom.
    const ELEMENT = { left: 40, top: 60, width: 1280, height: 1000 };
    const STAGE = { left: 0, top: 50, width: 1400, height: 1100 };

    it(`measures a client point against the painted picture, letterbox and all`, () => {
        expect(pictureAt({ clientX: 40, clientY: 160 }, ELEMENT, PICTURE)).toEqual({ x: 0, y: 0 });
        expect(pictureAt({ clientX: 40 + 640, clientY: 160 + 400 }, ELEMENT, PICTURE)).toEqual({ x: 1280, y: 800 });
    });

    it(`finds nothing in the letterbox or past an edge, and holds a drag's corner to the edge`, () => {
        expect(pictureAt({ clientX: 100, clientY: 120 }, ELEMENT, PICTURE)).toBeUndefined();
        expect(pictureAt({ clientX: 1400, clientY: 300 }, ELEMENT, PICTURE)).toBeUndefined();
        expect(pictureNear({ clientX: 1400, clientY: 120 }, ELEMENT, PICTURE)).toEqual({ x: 2560, y: 0 });
    });

    it(`places a box of the picture on the stage where the picture shows it`, () => {
        expect(onStage({ x: 200, y: 100, width: 400, height: 80 }, ELEMENT, STAGE, PICTURE)).toEqual({ x: 140, y: 160, width: 200, height: 40 });
    });

    it(`round-trips: the box drawn for a point's element sits under that point`, () => {
        const box = { x: 1000, y: 700, width: 300, height: 120 };
        const drawn = onStage(box, ELEMENT, STAGE, PICTURE);
        const middle = { clientX: STAGE.left + (drawn?.x ?? 0) + (drawn?.width ?? 0) / 2, clientY: STAGE.top + (drawn?.y ?? 0) + (drawn?.height ?? 0) / 2 };
        expect(pictureAt(middle, ELEMENT, PICTURE)).toEqual({ x: 1150, y: 760 });
    });

    it(`has nothing to measure on an element with no box yet`, () => {
        expect(pictureAt({ clientX: 1, clientY: 1 }, { left: 0, top: 0, width: 0, height: 0 }, PICTURE)).toBeUndefined();
        expect(onStage({ x: 0, y: 0, width: 1, height: 1 }, ELEMENT, STAGE, { width: 0, height: 0 })).toBeUndefined();
    });
});

describe(`drags`, () => {
    it(`spans the same rectangle whichever way the drag went`, () => {
        expect(spanOf({ x: 300, y: 200 }, { x: 100, y: 250 })).toEqual({ x: 100, y: 200, width: 200, height: 50 });
    });

    it(`reads a press that moved under five screen pixels as a click`, () => {
        expect(dragged({ clientX: 10, clientY: 10 }, { clientX: 13, clientY: 13 })).toBe(false);
        expect(dragged({ clientX: 10, clientY: 10 }, { clientX: 15, clientY: 10 })).toBe(true);
    });
});

describe(`cropAround`, () => {
    it(`keeps a margin around a large element`, () => {
        expect(cropAround({ x: 400, y: 300, width: 600, height: 200 }, PICTURE)).toEqual({
            x: 400 - CROP_MARGIN,
            y: 300 - CROP_MARGIN,
            width: 600 + 2 * CROP_MARGIN,
            height: 200 + 2 * CROP_MARGIN,
        });
    });

    it(`grows a tiny icon's still to the minimum about its middle`, () => {
        expect(cropAround({ x: 1000, y: 800, width: 16, height: 16 }, PICTURE)).toEqual({
            x: 1008 - CROP_MIN.width / 2,
            y: 808 - CROP_MIN.height / 2,
            width: CROP_MIN.width,
            height: CROP_MIN.height,
        });
    });

    it(`slides back inside the picture rather than running over its edge`, () => {
        expect(cropAround({ x: 0, y: 0, width: 16, height: 16 }, PICTURE)).toEqual({ x: 0, y: 0, width: CROP_MIN.width, height: CROP_MIN.height });
        expect(cropAround({ x: 2550, y: 1590, width: 10, height: 10 }, PICTURE)).toEqual({
            x: 2560 - CROP_MIN.width,
            y: 1600 - CROP_MIN.height,
            width: CROP_MIN.width,
            height: CROP_MIN.height,
        });
        expect(cropAround({ x: 0, y: 0, width: 2560, height: 1600 }, PICTURE)).toEqual({ x: 0, y: 0, width: 2560, height: 1600 });
    });
});

describe(`withinStill`, () => {
    it(`places the outline on a still taken at a different scale from the picture`, () => {
        // A frames-path still comes back at CSS size: half the picture's pixels.
        expect(withinStill({ x: 424, y: 324, width: 600, height: 200 }, { x: 400, y: 300, width: 648, height: 248 }, { width: 324, height: 124 })).toEqual({
            x: 12,
            y: 12,
            width: 300,
            height: 100,
        });
    });
});
