import { type Lch, readRgb, toLch, toRgb, written } from "./colour.js";
import { dark, darkCss, GROUND, type Role } from "./curves.js";

it("lays a plain page on the colour the browser shows until the page is there", () => {
    // `GROUND` (#1f1f1f) in the desktop app's browser/looks.rs is the same one: apart, a page would come up with a flicker.
    expect(written(toRgb(GROUND))).toBe("rgb(31, 31, 31)");
});

const WORDS: Readonly<Record<string, (...values: number[]) => number>> = {
    calc: (value = 0) => value,
    clamp: (low = 0, value = 0, high = 0) => Math.max(low, Math.min(value, high)),
    hypot: Math.hypot,
    max: Math.max,
    min: Math.min,
};

/** What an engine makes of `text`, a sum in the words of CSS, with `known` for its letters. */
const worked = (text: string, known: Readonly<Record<string, number>>): number => {
    const parts = text.match(/[\d.]+|[a-z]+|[-+*/(),]/g) ?? [];
    const sum = (): number => {
        let value = product();
        while (parts[0] === `+` || parts[0] === `-`) {
            value += (parts.shift() === `+` ? 1 : -1) * product();
        }
        return value;
    };
    const product = (): number => {
        let value = one();
        while (parts[0] === `*` || parts[0] === `/`) {
            value = parts.shift() === `*` ? value * one() : value / one();
        }
        return value;
    };
    const one = (): number => {
        const part = parts.shift() ?? ``;
        if (part === `-`) {
            return -one();
        }
        const word = part === `(` ? WORDS[`calc`] : WORDS[part];
        if (word === undefined) {
            return known[part] ?? Number(part);
        }
        if (part !== `(`) {
            parts.shift();
        }
        const values = [sum()];
        while (parts.shift() === `,`) {
            values.push(sum());
        }
        return word(...values);
    };
    return sum();
};

/** `colour` in `role` by the CSS for it. */
const byCss = (role: Role, { l, c, h, a: alpha }: Lch): Lch => {
    const turn = (h * Math.PI) / 180;
    const known = { l, a: c * Math.cos(turn), b: c * Math.sin(turn) };
    const [light = 0, a = 0, b = 0] = darkCss(role, `x`)
        .slice(`oklab(from x `.length, -` / alpha)`.length)
        .split(/ (?=calc\()/)
        .map((axis) => worked(axis, known));
    return { l: light, c: Math.hypot(a, b), h: (Math.atan2(b, a) * 180) / Math.PI, a: alpha };
};

const lch = (hex: string): Lch => {
    const rgb = readRgb(hex);
    if (rgb === undefined) {
        throw new Error(`no colour: ${hex}`);
    }
    return toLch(rgb);
};

// Greys with a tint first: asked for their hue, engines say they have none.
const COLOURS = `#18181b #21242c #1f2937 #334155 #64748b #71717a #e4e4e7 #f5f6fa #f8fafc #000000 #808080 #ffffff #1a365d #2563eb #16a34a #dc2626 #9333ea #facc15 #fde68a #dbeafe`;

it.each([`surface`, `ink`, `mark`, `line`, `shadow`] as const)(`makes of a variable's colour, as %s, what is made of one written out`, (role) => {
    for (const hex of COLOURS.split(` `)) {
        const [plain, css] = [dark(role, lch(hex)), byCss(role, lch(hex))].map((colour) => toRgb(colour));
        const apart = [`r`, `g`, `b`].map((channel) => Math.abs((plain?.[channel as `r`] ?? 0) - (css?.[channel as `r`] ?? 0)) * 255);
        expect({ hex, isNear: Math.max(...apart) <= 9, apart: apart.map(Math.round) }).toMatchObject({ hex, isNear: true });
    }
});
