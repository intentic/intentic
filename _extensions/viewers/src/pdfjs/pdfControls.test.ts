import { pageFromInput, wheelZoom } from "./pdfControls";

describe(`pageFromInput`, () => {
    it.each([
        [` 3 `, 12, 3],
        [`999`, 12, 12],
        [`-4`, 12, 1],
        [`next`, 12, undefined],
        [``, 12, undefined],
        [`2`, 0, undefined],
    ])(`reads "%s" of %d pages as %s`, (typed, pages, page) => {
        expect(pageFromInput(typed, pages)).toBe(page);
    });
});

describe(`wheelZoom`, () => {
    it(`follows a pinch by how far it moved: in for a negative delta, out for a positive one`, () => {
        const zoomIn = wheelZoom(-10, 0);
        const zoomOut = wheelZoom(10, 0);
        expect(zoomIn !== undefined && `scaleFactor` in zoomIn && zoomIn.scaleFactor > 1).toBe(true);
        expect(zoomOut !== undefined && `scaleFactor` in zoomOut && zoomOut.scaleFactor < 1).toBe(true);
    });

    it(`steps one stop per mouse notch, whatever unit the browser reports it in`, () => {
        expect(wheelZoom(-100, 0)).toEqual({ steps: 1 });
        expect(wheelZoom(100, 0)).toEqual({ steps: -1 });
        expect(wheelZoom(3, 1)).toEqual({ steps: -1 });
        expect(wheelZoom(-1, 2)).toEqual({ steps: 1 });
    });
});
