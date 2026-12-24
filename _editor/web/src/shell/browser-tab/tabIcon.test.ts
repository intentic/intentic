import { iconSvg, visibleSquare } from "./tabIcon";

describe(`the tab's icon`, () => {
    it(`keeps a plate's colour inside its attribute`, () => {
        expect(iconSvg({ kind: `asks`, count: 1, plate: { fill: `x" onload="y`, label: `#fff` } })).toContain(`fill="x&quot; onload=&quot;y"`);
    });
});

describe(`the tab's icon over the sandbox's logo`, () => {
    it(`keeps the lotus for a logo that is not an inline picture, and escapes one that is`, () => {
        expect(iconSvg(undefined, `https://example.com/logo.png`)).toContain(`<path d="M16 9.5`);
        expect(iconSvg(undefined, `data:image/svg+xml,<svg a="b"/>`)).toContain(`href="data:image/svg+xml,&lt;svg a=&quot;b&quot;/>"`);
    });
});

describe(`the icon of a sandbox without a logo`, () => {
    it(`greys the letter for offline, and escapes it`, () => {
        expect(iconSvg({ kind: `offline` }, undefined, undefined, `R`)).toMatch(/fill="#8f8a84">R<\/text>/);
        expect(iconSvg(undefined, undefined, undefined, `<`)).toContain(`>&lt;</text>`);
    });
});

describe(`the visible square of an upload`, () => {
    // An 8x8 picture, transparent but for a 4x2 bar from (2,3).
    const pixels = new Uint8ClampedArray(8 * 8 * 4);
    for (let y = 3; y < 5; y += 1) {
        for (let x = 2; x < 6; x += 1) {
            pixels[(y * 8 + x) * 4 + 3] = 255;
        }
    }

    it(`squares the visible bounds about their centre`, () => {
        expect(visibleSquare(pixels, 8, 8)).toEqual({ width: 8, height: 8, x: 2, y: 2, side: 4 });
    });

    it(`finds nothing in a picture with nothing to see`, () => {
        expect(visibleSquare(new Uint8ClampedArray(4 * 4 * 4), 4, 4)).toBeUndefined();
    });
});
