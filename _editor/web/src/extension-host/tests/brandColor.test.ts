// The subpath, not the barrel: brandColor.ts is pure arithmetic, and `@intentic/ui` would drag the whole component
// graph (and a `window`) into a node-environment suite.
import { brandPalette, contrastRatio, lightnessSeparation, officialHex } from "@intentic/ui/brand-color";

// Every brand in the catalog is legible in both schemes and keeps as much of its own colour as that allows. brandColor.ts
// computes the marks' colours, so it can be wrong quietly; the bar is asserted over the real hexes, pinned as
// cdn.simpleicons.org serves them. It is a perceptual distance, since a plain WCAG ratio can pass while a mark still
// reads as dirt on the dark card; the ratio stays as an independent check.
const CATALOG = {
    discord: `#5865F2`,
    docker: `#2496ED`,
    github: `#181717`,
    instagram: `#FF0069`,
    linux: `#FCC624`,
    npm: `#CB3837`,
    paperlessngx: `#17541F`,
    sentry: `#362D59`,
    stripe: `#635BFF`,
    whatsapp: `#25D366`,
    x: `#000000`,
    youtube: `#FF0000`,
} as const;

// The distances brandColor.ts places by, a hair under so 8-bit rounding can land on the boundary.
const MIN_SEPARATION_DARK = 0.44;
const MIN_SEPARATION_LIGHT = 0.41;
const MIN_CONTRAST = 4;

const paletteOf = (hex: string) => {
    const palette = brandPalette(hex);
    if (palette === undefined) {
        throw new Error(`no palette for ${hex}`);
    }
    return palette;
};
const channels = (hex: string): number[] => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

it.each(Object.entries(CATALOG))(`%s clears the separation bar in both schemes`, (_slug, hex) => {
    const { markDark, plateDark, markLight, plateLight } = paletteOf(hex);
    expect(lightnessSeparation(markDark, plateDark)).toBeGreaterThanOrEqual(MIN_SEPARATION_DARK);
    expect(lightnessSeparation(markLight, plateLight)).toBeGreaterThanOrEqual(MIN_SEPARATION_LIGHT);
    expect(contrastRatio(markDark, plateDark)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(contrastRatio(markLight, plateLight)).toBeGreaterThanOrEqual(MIN_CONTRAST);
});

it(`keeps a brand's own hex where the plate has room for it, and snaps a hueless one to the scheme's ink`, () => {
    expect(paletteOf(CATALOG.docker).markDark.toLowerCase()).toBe(CATALOG.docker.toLowerCase());
    expect(paletteOf(CATALOG.npm).markLight.toLowerCase()).toBe(CATALOG.npm.toLowerCase());
    const { markDark, plateDark, markLight, plateLight } = paletteOf(CATALOG.github);
    expect(contrastRatio(markDark, plateDark)).toBeGreaterThan(10);
    expect(contrastRatio(markLight, plateLight)).toBeGreaterThan(10);
});

it(`moves a mark along its own hue, spending chroma rather than lightness where sRGB runs out`, () => {
    // Sentry's near-black violet has to move on the dark plate, and must stay violet: blue over red over green.
    const [red = 0, green = 0, blue = 0] = channels(paletteOf(CATALOG.sentry).markDark);
    expect(blue).toBeGreaterThan(red);
    expect(red).toBeGreaterThan(green);
    // YouTube's red on the light plate has no colour at its chroma and the needed lightness: duller, never lighter.
    const youtube = channels(paletteOf(CATALOG.youtube).markLight);
    expect(youtube.slice(1)).toEqual([0, 0]);
    expect(youtube[0]).toBeLessThan(0xff);
});

it(`reads the official colour out of what the CDN serves, and declines anything that is not a colour`, () => {
    expect(officialHex(`<svg role="img" viewBox="0 0 24 24"><title>Docker</title><path d="M0 0h1" fill="#2496ED"/></svg>`)).toBe(`#2496ED`);
    expect(officialHex(`<html><body>Not Found</body></html>`)).toBeUndefined();
    expect([``, `currentColor`, `#12345`].map(brandPalette)).toEqual([undefined, undefined, undefined]);
});
