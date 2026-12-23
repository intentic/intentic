import type { Lch } from "./colour.js";

// WHAT EACH COLOUR OF A LIGHT PAGE IS IN THE DARK, by what it is used for. One table of curves is both the arithmetic done
// here on a colour that is known (`dark`) and the CSS that does it on one that is not until the page runs (`darkCss`: a
// variable, a mix), so the two can never disagree.
//
// What the curves hold to:
// - THE ORDER OF SURFACES NEAR WHITE STAYS. A white card on a grey page is above it, so in the dark the card is the lighter
//   one too. Turning lightness over, as a filter does, makes every card a hole.
// - A GREY THAT WAS A SHAPE OF ITS OWN STAYS ONE: a button or a tag darker than any page comes out lighter than any page.
// - TEXT KEEPS ITS RANK. Black becomes soft white, never white, and grey text stays the quieter one.
// - A BRAND COLOUR STAYS ITSELF: hue kept, light taken down only where it would glare.
// - WHAT WAS DARK ALREADY IS LEFT ALONE.

/** A `mark` is a shape drawn: ink where it is black or grey, and a colour of its own (a logo's) left as it is. */
export type Role = `surface` | `ink` | `mark` | `line` | `shadow`;

/** One straight piece of a curve: from `at` on, `is`. In between, a line. */
type Points = readonly (readonly [at: number, is: number])[];

// The lightness a grey surface gets. The step at 0.935 is where pages end and shapes begin.
const SURFACE: Points = [
    [0, 0.135],
    [0.2, 0.19],
    [0.32, 0.29],
    [0.55, 0.41],
    [0.75, 0.38],
    [0.925, 0.305],
    [0.942, 0.19],
    [0.97, 0.208],
    [1, 0.238],
];
/** The same for a small shape that was dark on something light (shapes.ts): the blacker it was, the more it still stands out. */
const RAISED: Points = [[0, 0.43], [0.32, 0.35], ...SURFACE.slice(3)];
// The lightness grey text gets. Past the turn it was light text already, on something dark.
const INK: Points = [
    [0, 0.905],
    [0.32, 0.86],
    [0.55, 0.74],
    [0.7, 0.63],
    [0.78, 0.78],
    [1, 1],
];
// Borders and rules: a hairline stays a hairline, and a white one still disappears into what is white.
const LINE: Points = [
    [0, 0.62],
    [0.4, 0.52],
    [0.75, 0.43],
    [0.93, 0.335],
    [0.97, 0.275],
    [1, 0.238],
];

const between = (points: Points, at: number): number => {
    const next = points.findIndex(([from]) => from >= at);
    const [last] = points.slice(-1);
    if (next <= 0) {
        return (next === 0 ? points[0] : last)?.[1] ?? at;
    }
    const [[x0, y0], [x1, y1]] = [points[next - 1] ?? [0, 0], points[next] ?? [1, 1]];
    return y0 + ((y1 - y0) * (at - x0)) / (x1 - x0);
};

const clamp = (low: number, value: number, high: number): number => Math.min(high, Math.max(low, value));
/** 0 below `from`, 1 above `to`, a line between: how far a colour has gone from grey to vivid. */
const ramp = (value: number, from: number, to: number): number => clamp(0, (value - from) / (to - from), 1);

// From grey to a colour of its own.
const VIVID = [0.05, 0.12] as const;

/** The lightness above which a surface is light even in the dark (a yellow button), and its text dark. */
export const LIGHT_SURFACE = 0.66;

const surface = ({ l, c, h, a }: Lch): Lch => {
    const vivid = ramp(c, ...VIVID);
    // Yellow has no dark: what a dark yellow is called is mud. It goes to amber instead, and stays bright.
    const yellow = ramp(h, 70, 85) * (1 - ramp(h, 112, 125));
    const tint = between(SURFACE, l) + Math.min(c, 0.06) * 1.1 * ramp(l, 0.6, 0.8);
    const brand = clamp(0.36, l, 0.6 + 0.14 * yellow * ramp(l, 0.75, 0.85));
    const lightness = l < 0.36 ? Math.min(between(SURFACE, l), l + 0.12) : tint + (brand - tint) * vivid;
    const chroma = l > 0.6 ? c * (0.8 + 0.1 * vivid) : c;
    return { l: lightness, c: Math.min(chroma, 0.05 + 0.13 * vivid), h: h - 14 * yellow * (1 - vivid * 0.4), a };
};

const ink = ({ l, c, h, a }: Lch): Lch => {
    const vivid = ramp(c, 0.04, 0.1);
    const grey = between(INK, l);
    // Coloured text has to be light enough to read and coloured enough to tell; past that it only shouts.
    const lightness = grey + (Math.max(0.76, l) - grey) * vivid;
    // Blue lifted goes violet unless its hue is held back.
    const blue = ramp(h, 250, 262) * (1 - ramp(h, 285, 300));
    return { l: lightness, c: Math.min(c, 0.125), h: h - 15 * blue * ramp(0.7 - l, 0, 0.2), a };
};

// From a colour too grey or too dark to be seen on a dark page to one that shows as it is.
const [OWN_COLOUR, OWN_LIGHT] = [[0.07, 0.12] as const, [0.42, 0.55] as const];
const mark = (colour: Lch): Lch => {
    const own = ramp(colour.c, ...OWN_COLOUR) * ramp(colour.l, ...OWN_LIGHT);
    const lifted = ink(colour);
    return {
        l: lifted.l + (colour.l - lifted.l) * own,
        c: lifted.c + (colour.c - lifted.c) * own,
        h: lifted.h + (colour.h - lifted.h) * own,
        a: colour.a,
    };
};

const line = ({ l, c, h, a }: Lch): Lch => {
    const vivid = ramp(c, ...VIVID);
    const grey = between(LINE, l);
    return { l: grey + (clamp(0.46, l, 0.64) - grey) * vivid, c: Math.min(c, 0.15), h, a };
};

const shadow = ({ l, c, h, a }: Lch): Lch => {
    // A shadow has less to fall on in the dark, so it is made deeper; a white edge that lit a button is all but gone.
    const light = ramp(l, 0.55, 0.8);
    return { l: l * light, c: c * light, h, a: Math.min(1, a * (1.7 - 1.6 * light)) };
};

const CURVES: Readonly<Record<Role, (colour: Lch) => Lch>> = { surface, ink, mark, line, shadow };

/** A colour of a light page, as `role` shows it in the dark. */
export const dark = (role: Role, colour: Lch): Lch => (colour.a === 0 ? colour : CURVES[role](colour));

/** The page's own ground where a site draws none. */
export const GROUND: Lch = { l: between(SURFACE, 1), c: 0, h: 0, a: 1 };
/** Text no site gave a colour. */
export const PLAIN_INK: Lch = { l: between(INK, 0), c: 0, h: 0, a: 1 };
/** Text on a surface that stays light. */
export const DARK_INK: Lch = { l: 0.2, c: 0, h: 0, a: 1 };

/* THE SAME, FOR A COLOUR ONLY THE PAGE KNOWS: CSS's relative colours, given the curves as sums of clamped pieces. In
   OKLab, by its two axes: asked in OKLCH, an engine says a colour near grey has no hue, and what is made of it is red. */

const n = (value: number): string => String(Number(value.toFixed(4)));

// A curve through points is its first value and, for each piece, how far along it the colour is times how much it adds.
const piecesOf = (points: Points): string =>
    [
        n(points[0]?.[1] ?? 0),
        ...points.slice(1).map(([x1, y1], at) => {
            const [x0, y0] = points[at] ?? [0, 0];
            return `${n((y1 - y0) / (x1 - x0))} * (clamp(${n(x0)}, l, ${n(x1)}) - ${n(x0)})`;
        }),
    ].join(` + `);
const rampCss = (value: string, from: number, to: number): string => `clamp(0, (${value} - ${n(from)}) / ${n(to - from)}, 1)`;

const CHROMA = `hypot(a, b)`;
/** How much of its chroma a colour keeps, to have no more than `most`. */
const upTo = (most: string, share = `1`): string => `min(${share}, ${most} / max(${CHROMA}, 0.0001))`;
/** 1 for a hue within `full` degrees of `middle`, 0 past `none`, a line between: told by direction, for want of the hue. */
const nearHue = (middle: number, full: number, none: number): string => {
    const cos = (degrees: number): number => Math.cos((degrees * Math.PI) / 180);
    return rampCss(`(${n(cos(middle))} * a + ${n(cos(middle - 90))} * b) / max(${CHROMA}, 0.0001)`, cos(none), cos(full));
};

/** Lightness and the two axes, in CSS. */
type Axes = readonly [l: string, a: string, b: string];

/** The colour's two axes at `share` of its chroma, turned back by as much of `degrees` as `by` says. */
const turned = (share: string, degrees: number, by: string): readonly [a: string, b: string] => {
    const [across, along] = [Math.sin((degrees * Math.PI) / 180), 1 - Math.cos((degrees * Math.PI) / 180)];
    const axis = (own: string, other: string): string => `(${own} * (1 - ${n(along)} * ${by}) ${other} * ${n(across)} * ${by}) * ${share}`;
    return [axis(`a`, `+ b`), axis(`b`, `- a`)];
};

const surfaceCss = (points: Points): Axes => {
    const vivid = rampCss(CHROMA, ...VIVID);
    const yellow = nearHue(98, 14, 28);
    const tint = `(${piecesOf(points)} + min(${CHROMA}, 0.06) * 1.1 * ${rampCss(`l`, 0.6, 0.8)})`;
    // What is darker than the darkest a colour is made is left so.
    const brand = `min(0.6 + 0.14 * ${yellow} * ${rampCss(`l`, 0.75, 0.85)}, max(l, 0.36 * ${rampCss(`l`, 0.355, 0.36)}))`;
    return [
        `${tint} * (1 - ${vivid}) + ${brand} * ${vivid}`,
        ...turned(
            upTo(`(0.05 + 0.13 * ${vivid})`, `1 - (0.2 - 0.1 * ${vivid}) * ${rampCss(`l`, 0.6, 0.605)}`),
            14,
            `(${yellow} * (1 - 0.4 * ${vivid}))`,
        ),
    ];
};

const inkCss = ((): Axes => {
    const vivid = rampCss(CHROMA, 0.04, 0.1);
    const blue = `(${nearHue(274, 12, 25)} * ${rampCss(`0.7 - l`, 0, 0.2)})`;
    return [`(${piecesOf(INK)}) * (1 - ${vivid}) + max(0.76, l) * ${vivid}`, ...turned(upTo(`0.125`), 15, blue)];
})();

const markCss = ((): Axes => {
    const own = `(${rampCss(CHROMA, ...OWN_COLOUR)} * ${rampCss(`l`, ...OWN_LIGHT)})`;
    const mixed = (lifted: string, plain: string): string => `(${lifted}) * (1 - ${own}) + ${plain} * ${own}`;
    return [mixed(inkCss[0], `l`), mixed(inkCss[1], `a`), mixed(inkCss[2], `b`)];
})();

const lineCss = ((): Axes => {
    const vivid = rampCss(CHROMA, ...VIVID);
    return [`(${piecesOf(LINE)}) * (1 - ${vivid}) + clamp(0.46, l, 0.64) * ${vivid}`, `a * ${upTo(`0.15`)}`, `b * ${upTo(`0.15`)}`];
})();

const LIT = rampCss(`l`, 0.55, 0.8);
const written = (axes: Axes): string => axes.map((axis) => `calc(${axis})`).join(` `);
const CSS_CURVES: Readonly<Record<Role, string>> = {
    surface: written(surfaceCss(SURFACE)),
    ink: written(inkCss),
    mark: written(markCss),
    line: written(lineCss),
    shadow: written([`l * ${LIT}`, `a * ${LIT}`, `b * ${LIT}`]),
};
const RAISED_CSS = written(surfaceCss(RAISED));

/** The same change to a colour written as something only the page can work out (`var(--panel)`). */
export const darkCss = (role: Role, colour: string): string => `oklab(from ${colour} ${CSS_CURVES[role]} / alpha)`;

/** A small dark shape's ground, raised off what it stands on. */
export const raisedCss = (colour: string): string => `oklab(from ${colour} ${RAISED_CSS} / alpha)`;
