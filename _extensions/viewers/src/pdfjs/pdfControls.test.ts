import { chord, pageFromInput, primaryHeld, wheelZoom, zoomPercent } from "./pdfControls";

describe(`pageFromInput`, () => {
    it(`goes to the page typed, ignoring the spaces around it`, () => {
        expect(pageFromInput(`7`, 12)).toBe(7);
        expect(pageFromInput(` 3 `, 12)).toBe(3);
    });

    it(`lands on the last page past the end, and the first below it`, () => {
        expect(pageFromInput(`999`, 12)).toBe(12);
        expect(pageFromInput(`0`, 12)).toBe(1);
        expect(pageFromInput(`-4`, 12)).toBe(1);
    });

    it(`goes nowhere for words, an empty field, or a document with no pages`, () => {
        expect(pageFromInput(`next`, 12)).toBeUndefined();
        expect(pageFromInput(``, 12)).toBeUndefined();
        expect(pageFromInput(`2`, 0)).toBeUndefined();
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

    it(`does nothing for a sideways scroll`, () => {
        expect(wheelZoom(0, 0)).toBeUndefined();
    });
});

describe(`primaryHeld`, () => {
    it(`reads ⌘ alone on a Mac, leaving ⌃ to its text fields`, () => {
        expect(primaryHeld({ metaKey: true, ctrlKey: false }, true)).toBe(true);
        expect(primaryHeld({ metaKey: false, ctrlKey: true }, true)).toBe(false);
    });

    it(`reads Ctrl alone elsewhere`, () => {
        expect(primaryHeld({ metaKey: false, ctrlKey: true }, false)).toBe(true);
        expect(primaryHeld({ metaKey: true, ctrlKey: true }, false)).toBe(false);
    });
});

describe(`chord`, () => {
    it(`draws ⌘F on a Mac and the reader's word for Ctrl elsewhere`, () => {
        expect(chord(`F`, true, `Strg`)).toBe(`⌘F`);
        expect(chord(`F`, false, `Strg`)).toBe(`Strg+F`);
    });
});

describe(`zoomPercent`, () => {
    it(`rounds pdf.js's scale to a whole percent`, () => {
        expect(zoomPercent(1)).toBe(100);
        expect(zoomPercent(1.2549)).toBe(125);
    });
});
