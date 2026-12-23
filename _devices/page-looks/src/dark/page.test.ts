import { noted } from "./declarations.js";
import { redrawn } from "./drawings.js";
import { declarationsIn, holding, saying } from "./marks.js";
import { inkOf } from "./pictures.js";
import { meanOf } from "./shades.js";

/** A picture of `cells` across and down, each a colour or nothing. */
const picture = (side: number, colour: (x: number, y: number) => readonly [number, number, number] | undefined): Uint8ClampedArray =>
    Uint8ClampedArray.from({ length: side * side * 4 }, (_, at) => {
        const cell = Math.floor(at / 4);
        const found = colour(cell % side, Math.floor(cell / side));
        return found === undefined ? 0 : (found[at % 4] ?? 255);
    });

describe(`a picture`, () => {
    it(`of black letters on nothing is ink, with a dot of colour in it too`, () => {
        expect(inkOf(picture(20, (x) => (x % 3 === 0 ? [20, 20, 20] : undefined)))).toBe(`dark`);
        expect(inkOf(picture(20, (x, y) => (x % 3 !== 0 ? undefined : y < 10 ? [20, 20, 20] : [40, 90, 220])))).toBe(`dark`);
    });

    it(`that is a photograph, a white mark, or one on paper of its own is not`, () => {
        // A black shoe cut out of its background: dark, and of every shade.
        expect(inkOf(picture(20, (x, y) => (x < 6 ? undefined : [x * 7, y * 8, x * 7])))).toBe(`other`);
        expect(inkOf(picture(20, (x) => (x % 3 === 0 ? [250, 250, 250] : undefined)))).toBe(`other`);
        expect(inkOf(picture(20, (x) => (x % 3 === 0 ? [20, 20, 20] : [255, 255, 255])))).toBe(`other`);
    });

    it(`is as light as the part of it words stand on`, () => {
        const half = picture(12, (x) => (x < 6 ? [255, 255, 255] : [0, 0, 0]));
        expect(meanOf(half, [0, 3], [0, 11])).toEqual({ r: 1, g: 1, b: 1, a: 1 });
        expect(meanOf(half, [8, 11], [2, 2]).r).toBe(0);
        expect(meanOf(half, [4, 7], [0, 0]).r).toBe(0.5);
    });
});

describe(`a drawing written into a stylesheet`, () => {
    const ink = (colour: string): string | undefined => (/^(?:#000|#333|black)$/.test(colour) ? `rgb(220, 220, 220)` : undefined);
    const drawn = (url: string | undefined): string => decodeURIComponent(/svg\+xml,(.*)"\)$/.exec(url ?? ``)?.[1] ?? ``);

    it(`has its dark ink made light, however it is written, and what is light in it left`, () => {
        const plain = `url("data:image/svg+xml;charset=utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' fill='none'%3E%3Cpath stroke='%23333' fill='%23fff'/%3E%3C/svg%3E")`;
        expect(drawn(redrawn(plain, ink))).toContain(`stroke='rgb(220, 220, 220)' fill='#fff'`);
        const base64 = `url("data:image/svg+xml;base64,${btoa(`<svg><path style="fill:#000"/></svg>`)}")`;
        expect(drawn(redrawn(base64, ink))).toContain(`style="fill:rgb(220, 220, 220)"`);
    });

    it(`that says no colour is black, and is made light by its root`, () => {
        expect(drawn(redrawn(`url("data:image/svg+xml,%3Csvg%3E%3Cpath d='M0'/%3E%3C/svg%3E")`, ink))).toStartWith(`<svg fill="rgb(220, 220, 220)"`);
    });

    it(`is left where nothing in it changes, and where it is no drawing`, () => {
        expect(redrawn(`url("data:image/svg+xml,%3Csvg fill='%23fff'%3E%3C/svg%3E")`, ink)).toBeUndefined();
        expect(redrawn(`url("data:image/png;base64,AAAA")`, ink)).toBeUndefined();
        expect(redrawn(`url("https://a.test/x.svg")`, ink)).toBeUndefined();
        expect(redrawn(`url("data:image/svg+xml,%zz")`, ink)).toBeUndefined();
    });
});

describe(`a stylesheet's own text`, () => {
    it(`has a note of each shorthand with a variable in it, and of nothing else`, () => {
        const text = `.a{color:red;border:1px solid var(--line, rgba(0,0,0,.1));border-left:0}.b{background:#fff}.c{background-color:var(--x)}`;
        expect(noted(text)).toBe(
            `.a{color:red;--intentic-was-border:1px solid var(--line, rgba(0,0,0,.1));border:1px solid var(--line, rgba(0,0,0,.1));border-left:0}.b{background:#fff}.c{background-color:var(--x)}`,
        );
    });

    it(`is read past brackets, quotes and a last declaration with no end`, () => {
        expect(noted(`.a{background:url("a;b}.png") var(--x)}`)).toBe(
            `.a{--intentic-was-background:url("a;b}.png") var(--x);background:url("a;b}.png") var(--x)}`,
        );
        expect(noted(`.a{ border-color : var(--x) !important }`)).toContain(`--intentic-was-border-color:var(--x) !important ;border-color:`);
    });
});

describe(`a colour written on an element`, () => {
    it(`is read as one declaration of its style, past what is quoted and bracketed`, () => {
        expect(declarationsIn(`background:url("a;b"); color: #333;;width:calc(1px;)`)).toEqual([
            `background:url("a;b")`,
            `color: #333`,
            `width:calc(1px;)`,
        ]);
    });

    it(`is found by what it says and not by what only looks like it`, () => {
        const found = holding(`color:#fff`);
        expect(found).toContain(`[style^="color:#fff"]`);
        expect(found).toContain(`[style*=";color:#fff"]`);
        expect(found).not.toContain(`[style*="color:#fff"]`);
        expect(saying(`fill`, `a"b`)).toBe(`:where([fill="a\\"b"])`);
    });
});
