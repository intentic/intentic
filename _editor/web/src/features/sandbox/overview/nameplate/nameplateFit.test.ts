import { fitNameplate, type NameplateWidths } from "./nameplateFit";

// The order the heading gives way in, as the widths a pane hands it. A browser measures them; here they are the numbers
// the demo's acme-shop heading came to (2026-12-05): a 130px name, a 40px version, the image folded to 26px and whole
// at 410px.
const acme = (area: number, overrides: Partial<NameplateWidths> = {}): NameplateWidths => ({
    area,
    name: 130,
    gap: 16,
    version: 40,
    factsGap: 6,
    imageFolded: 26,
    imageWhole: 410,
    ...overrides,
});

describe(`fitNameplate`, () => {
    it(`keeps everything on the name's line, the image whole, while it all fits`, () => {
        // 130 + 16 + 410 + 6 + 40 = 602
        expect(fitNameplate(acme(602))).toEqual({ stacked: false, imageWhole: true });
    });

    it(`folds the image before the facts leave the name's line, and keeps the version as it is`, () => {
        expect(fitNameplate(acme(601))).toEqual({ stacked: false, imageWhole: false });
        // 130 + 16 + 26 + 6 + 40 = 218: the narrowest line that still holds the name and both facts.
        expect(fitNameplate(acme(218))).toEqual({ stacked: false, imageWhole: false });
    });

    it(`drops the facts under the name only once the folded image no longer fits beside it`, () => {
        expect(fitNameplate(acme(217))).toEqual({ stacked: true, imageWhole: false });
    });

    it(`spells the image out again under the name when that line has room for it`, () => {
        // A long name takes the line; under it the facts have the whole column.
        expect(fitNameplate(acme(460, { name: 420 }))).toEqual({ stacked: true, imageWhole: true });
    });

    it(`gives a heading with no image only the version to place`, () => {
        expect(fitNameplate(acme(186, { imageFolded: 0, imageWhole: 0 }))).toEqual({ stacked: false, imageWhole: true });
        expect(fitNameplate(acme(185, { imageFolded: 0, imageWhole: 0 }))).toEqual({ stacked: true, imageWhole: true });
    });

    it(`never stacks a heading that has no facts at all`, () => {
        expect(fitNameplate(acme(80, { version: 0, imageFolded: 0, imageWhole: 0 }))).toEqual({ stacked: false, imageWhole: true });
    });

    it(`places an image with no version beside the name without counting a gap for the missing chip`, () => {
        // 130 + 16 + 410 = 556
        expect(fitNameplate(acme(556, { version: 0 }))).toEqual({ stacked: false, imageWhole: true });
        expect(fitNameplate(acme(555, { version: 0 }))).toEqual({ stacked: false, imageWhole: false });
    });

    it(`does not fold a chip over a fraction of a pixel read back under what was laid out`, () => {
        expect(fitNameplate(acme(601.6))).toEqual({ stacked: false, imageWhole: true });
    });
});
