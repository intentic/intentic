// WHAT THE SITE WEARS, read from the stylesheets themselves. A page needs a look's colours in places CSS does not reach (the
// theme-color a browser paints its bar in, the picture a sharing card is drawn on, which set of screenshots to ship), and a
// copy kept for those is the one nobody remembers when the look changes. So src/styles/look.css says which look is worn,
// src/styles/looks/ says what it is, and this reads both.

/** The stylesheets of src/styles/looks, by name without `.css`. */
export type Sheets = Readonly<Record<string, string>>;

export type Scheme = "dark" | "light";

export interface Worn {
    /** The look's file in src/styles/looks, and the name of its picture and its set of screenshots. */
    readonly look: string;
    /** The media query it is worn under; absent when everybody gets it. */
    readonly media: string | undefined;
}

const uncommented = (css: string): string => css.replaceAll(/\/\*[\s\S]*?\*\//gu, "");

/** The looks look.css imports: one for everybody, or a dark and a light one for the reader's own scheme. */
export const wornLooks = (lookCss: string): readonly Worn[] => {
    const worn = [...uncommented(lookCss).matchAll(/@import\s+"\.\/looks\/([\w-]+)\.css"\s*([^;]*);/gu)].map(([, look = "", media = ""]) => ({
        look,
        media: media.trim() === "" ? undefined : media.trim(),
    }));
    const schemes = worn.map(({ media }) => media).toSorted();
    const everybody = worn.length === 1 && schemes[0] === undefined;
    const byScheme = worn.length === 2 && schemes[0] === "(prefers-color-scheme: dark)" && schemes[1] === "(prefers-color-scheme: light)";
    if (!everybody && !byScheme) {
        throw new Error("src/styles/look.css imports one look for everybody, or two, each under its own (prefers-color-scheme: …)");
    }
    return worn;
};

/** Where the character at `from` closes: the end of a declaration or a block, past any string or bracket on the way. */
const until = (css: string, from: number, stops: string): number => {
    let quote = "";
    let depth = 0;
    for (let at = from; at < css.length; at += 1) {
        const char = css.charAt(at);
        if (quote !== "") {
            quote = char === quote ? "" : quote;
        } else if (char === `"` || char === `'`) {
            quote = char;
        } else if (depth === 0 && stops.includes(char)) {
            return at;
        } else if ("({".includes(char)) {
            depth += 1;
        } else if (")}".includes(char)) {
            depth -= 1;
        }
    }
    return css.length;
};

/** Every custom property the sheet's top-level `:root` blocks declare, or another selector's. What a media query or a layer
 *  holds is left out. */
export const blockTokens = (css: string, selector = ":root"): Map<string, string> => {
    const tokens = new Map<string, string>();
    const text = uncommented(css);
    for (let at = 0; at < text.length;) {
        const open = until(text, at, "{;");
        if (text.charAt(open) !== "{") {
            at = open + 1;
            continue;
        }
        const close = until(text, open + 1, "}");
        if (text.slice(at, open).trim() === selector) {
            for (let from = open + 1; from < close;) {
                const end = Math.min(until(text, from, ";"), close);
                const [, name, value] = /^\s*(--[\w-]+)\s*:([\s\S]*)$/u.exec(text.slice(from, end)) ?? [];
                if (name !== undefined && value !== undefined) {
                    tokens.set(name, value.replaceAll(/\s+/gu, " ").trim());
                }
                from = end + 1;
            }
        }
        at = close + 1;
    }
    return tokens;
};

/** A look as the browser reads it: the recipes it imports, then its own answers over them. */
export const lookCss = (look: string, sheets: Sheets): string => {
    const css = sheets[look];
    if (css === undefined) {
        throw new Error(`No look "${look}" in src/styles/looks`);
    }
    const own = uncommented(css);
    const imported = [...own.matchAll(/@import\s+"\.\/([\w-]+)\.css"\s*;/gu)].map(([, name = ""]) => lookCss(name, sheets));
    return [...imported, own.replaceAll(/@import[^;]*;/gu, "")].join("\n");
};

export const lookTokens = (look: string, sheets: Sheets): Map<string, string> => blockTokens(lookCss(look, sheets));

/** Whether a look is a dark one or a light one: its `color-scheme`. */
export const lookScheme = (look: string, sheets: Sheets): Scheme => {
    const [, scheme] = /[^-]color-scheme:\s*(dark|light)\s*;/u.exec(lookCss(look, sheets)) ?? [];
    if (scheme !== "dark" && scheme !== "light") {
        throw new Error(`src/styles/looks/${look}.css does not say its color-scheme`);
    }
    return scheme;
};

/** A colour as Oklab and its alpha. */
interface Colour {
    readonly lab: readonly [number, number, number];
    readonly alpha: number;
}

const linear = (channel: number): number => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
const gamma = (channel: number): number => (channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055);

const fromSrgb = (red: number, green: number, blue: number, alpha: number): Colour => {
    const [r, g, b] = [linear(red / 255), linear(green / 255), linear(blue / 255)];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return {
        lab: [
            0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
        ],
        alpha,
    };
};

const toSrgb = ([light, a, b]: Colour["lab"]): readonly [number, number, number] => {
    const l = (light + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (light - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (light - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const channel = (value: number): number => Math.round(Math.min(1, Math.max(0, gamma(value))) * 255);
    return [
        channel(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
        channel(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
        channel(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    ];
};

/** One colour over another, or two stirred together, by the weight of the first. Premultiplied, as CSS mixes. */
const mix = (first: Colour, second: Colour, weight: number): Colour => {
    const alpha = first.alpha * weight + second.alpha * (1 - weight);
    const part = (at: 0 | 1 | 2): number =>
        alpha === 0 ? 0 : (first.lab[at] * first.alpha * weight + second.lab[at] * second.alpha * (1 - weight)) / alpha;
    return { lab: [part(0), part(1), part(2)], alpha };
};

const NAMED: Readonly<Record<string, Colour>> = {
    black: fromSrgb(0, 0, 0, 1),
    white: fromSrgb(255, 255, 255, 1),
    transparent: fromSrgb(0, 0, 0, 0),
};

/** The forms the looks are written in: a hex, `rgb(r g b / a)`, `oklch(l% c h)`, `color-mix(in …, a p%, b)` and `var()`. */
const parse = (value: string, tokens: ReadonlyMap<string, string>): Colour => {
    const text = value.replaceAll(/var\((--[\w-]+)\)/gu, (_, name: string) => {
        const answer = tokens.get(name);
        if (answer === undefined) {
            throw new Error(`${name} is not answered by the look`);
        }
        return answer;
    });
    if (text.includes("var(--")) {
        return parse(text, tokens);
    }
    const named = NAMED[text];
    if (named !== undefined) {
        return named;
    }
    const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/iu.exec(text);
    if (hex !== null) {
        const [red = 0, green = 0, blue = 0] = hex.slice(1).map((pair) => Number.parseInt(pair, 16));
        return fromSrgb(red, green, blue, 1);
    }
    const rgb = /^rgba?\(\s*(\d+),? (\d+),? (\d+)(?:(?: \/|,) ([\d.]+))?\s*\)$/u.exec(text);
    if (rgb !== null) {
        const [red = 0, green = 0, blue = 0, alpha = 1] = rgb.slice(1).map((part) => (part === undefined ? 1 : Number(part)));
        return fromSrgb(red, green, blue, alpha);
    }
    const oklch = /^oklch\(\s*([\d.]+)% ([\d.]+) ([\d.]+)\s*\)$/u.exec(text);
    if (oklch !== null) {
        const [light = 0, chroma = 0, hue = 0] = oklch.slice(1).map(Number);
        const angle = (hue * Math.PI) / 180;
        return { lab: [light / 100, chroma * Math.cos(angle), chroma * Math.sin(angle)], alpha: 1 };
    }
    // Only `transparent` is ever mixed in srgb here, where the space makes no difference: it thins the other colour.
    if (text.startsWith("color-mix(in oklab, ") || text.startsWith("color-mix(in srgb, ")) {
        const from = text.indexOf(",") + 1;
        const between = until(text, from, ",");
        const [, first, percent] = /^\s*([\s\S]+) ([\d.]+)%$/u.exec(text.slice(from, between)) ?? [];
        if (first !== undefined && percent !== undefined) {
            return mix(parse(first, tokens), parse(text.slice(between + 1, -1).trim(), tokens), Number(percent) / 100);
        }
    }
    throw new Error(`Not a colour this reads: ${text}`);
};

/** A token as the hex a browser would paint, over `ground` when the colour lets something through. */
export const lookColour = (tokens: ReadonlyMap<string, string>, name: string, ground = "--color-canvas"): string => {
    const colour = parse(`var(${name})`, tokens);
    if (colour.alpha === 1) {
        return `#${toSrgb(colour.lab)
            .map((channel) => channel.toString(16).padStart(2, "0"))
            .join("")}`;
    }
    // What is painted over a ground is mixed in the screen's own space, not Oklab.
    const [over, under] = [toSrgb(colour.lab), toSrgb(parse(`var(${ground})`, tokens).lab)];
    const channels = over.map((channel, at) => Math.round(channel * colour.alpha + (under[at] ?? 0) * (1 - colour.alpha)));
    return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
};
