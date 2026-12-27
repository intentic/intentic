import { blockTokens, lookColour, lookScheme, lookTokens, wornLooks } from "./look";

const colour = (value: string, tokens: Record<string, string> = {}): string =>
    lookColour(new Map([["--color-canvas", "#000000"], ...Object.entries(tokens), ["--asked", value]]), "--asked");

describe(`which look is worn`, () => {
    it(`is one for everybody`, () => {
        expect(wornLooks(`/* @import "./looks/old.css"; */ @import "./looks/sunset.css";`)).toEqual([{ look: `sunset`, media: undefined }]);
    });
    it(`is one by day and one by night`, () => {
        const css = `@import "./looks/a.css" (prefers-color-scheme: dark);\n@import "./looks/b.css" (prefers-color-scheme: light);`;
        expect(wornLooks(css)).toEqual([
            { look: `a`, media: `(prefers-color-scheme: dark)` },
            { look: `b`, media: `(prefers-color-scheme: light)` },
        ]);
    });
    it(`leaves no reader without one, and none with two`, () => {
        expect(() => wornLooks(``)).toThrow(/imports one look/);
        expect(() => wornLooks(`@import "./looks/a.css" (prefers-color-scheme: dark);`)).toThrow(/imports one look/);
        expect(() => wornLooks(`@import "./looks/a.css"; @import "./looks/b.css" (prefers-color-scheme: light);`)).toThrow(/imports one look/);
    });
});

describe(`what a look answers`, () => {
    const sheets = {
        night: `:root { color-scheme: dark; --a: 1; --b: var(--a); } @layer components { :root .btn { --cut: 1px; } }`,
        dusk: `@import "./night.css"; /* --a: 9; */ :root { --a: 2; --art: url("data:image/svg+xml;x='};'"); } @media (max-width: 1px) { :root { --a: 3; } }`,
        blank: `:root { --a: 1; }`,
    };
    it(`is its own over what it imports, without what a query or a layer holds`, () => {
        expect(Object.fromEntries(lookTokens(`dusk`, sheets))).toEqual({
            "--a": `2`,
            "--b": `var(--a)`,
            "--art": `url("data:image/svg+xml;x='};'")`,
        });
    });
    it(`says its scheme, inherited or not at all`, () => {
        expect(lookScheme(`dusk`, sheets)).toBe(`dark`);
        expect(() => lookScheme(`blank`, sheets)).toThrow(/color-scheme/);
        expect(() => lookTokens(`noon`, sheets)).toThrow(/No look "noon"/);
    });
    it(`reads another selector's block`, () => {
        expect([...blockTokens(`[data-x="a"] { --a: 1; } :root { --a: 2; }`, `[data-x="a"]`)]).toEqual([[`--a`, `1`]]);
    });
});

// The hexes are what Chromium paints for the same value, give or take one step where it rounds an alpha.
describe(`a colour as a browser paints it`, () => {
    it(`resolves the forms a look is written in`, () => {
        expect(colour(`#0F131D`)).toBe(`#0f131d`);
        expect(colour(`oklch(15.6% 0.02 267)`)).toBe(`#090c15`);
        expect(colour(`var(--ink)`, { "--ink": `var(--pale)`, "--pale": `rgb(214 224 255)` })).toBe(`#d6e0ff`);
        expect(colour(`rgb(var(--edge) / 1)`, { "--edge": `196 208 245` })).toBe(`#c4d0f5`);
    });
    it(`mixes in Oklab, one mix inside another`, () => {
        expect(colour(`color-mix(in oklab, #000000 50%, #ffffff)`)).toBe(`#636363`);
        expect(colour(`color-mix(in oklab, color-mix(in oklab, #000000 50%, #ffffff) 100%, black)`)).toBe(`#636363`);
    });
    it(`paints what lets light through over the canvas`, () => {
        expect(colour(`rgb(255 255 255 / 0.5)`)).toBe(`#808080`);
        expect(colour(`color-mix(in srgb, #ffffff 50%, transparent)`)).toBe(`#808080`);
        expect(colour(`rgba(201, 160, 92, 0.1)`, { "--color-canvas": `#0f0d0a` })).toBe(`#221c12`);
    });
    it(`refuses what it cannot read`, () => {
        expect(() => colour(`var(--nobody)`)).toThrow(/--nobody is not answered/);
        expect(() => colour(`rebeccapurple`)).toThrow(/Not a colour/);
    });
});
