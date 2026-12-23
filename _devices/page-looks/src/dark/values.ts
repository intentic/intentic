import { type Lch, readRgb, type Rgb, toLch, toRgb, written } from "./colour.js";
import { dark, darkCss, LIGHT_SURFACE, type Role } from "./curves.js";
import { redrawn } from "./drawings.js";

// ONE CSS VALUE, ITS COLOURS CHANGED AND THE REST OF IT LEFT AS IT WAS: a gradient keeps its angle and its stops, a shadow
// its size. Colours are found by reading the value as CSS does, so `url(red.png)` and `--red-600` are not red.

/** What the engine makes of a colour written in any way it knows; undefined for text that is no colour. */
export type ReadColour = (text: string) => Rgb | undefined;

/** The name a variable's colour has in a role, and whether the page has been seen to give the variable a value. */
export type Derived = (name: string, role: Role) => { readonly name: string; readonly isSet: boolean };

const COLOUR_FUNCTIONS = new Set([`rgb`, `rgba`, `hsl`, `hsla`, `hwb`, `lab`, `lch`, `oklab`, `oklch`, `color`, `color-mix`]);

const NAMES = new Set(
    (
        `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse ` +
        `chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta ` +
        `darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet ` +
        `deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green ` +
        `greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral ` +
        `lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ` +
        `lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple ` +
        `mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite ` +
        `navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink ` +
        `plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue ` +
        `slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen`
    ).split(` `),
);

/** Where the bracket opened at `from` closes, one past it; the end of the text where it never does. */
const closing = (text: string, from: number): number => {
    let depth = 0;
    for (let at = from; at < text.length; at += 1) {
        const char = text[at];
        if (char === `"` || char === `'`) {
            const end = text.indexOf(char, at + 1);
            at = end === -1 ? text.length : end;
        } else if (char === `(`) {
            depth += 1;
        } else if (char === `)`) {
            depth -= 1;
            if (depth === 0) {
                return at + 1;
            }
        }
    }
    return text.length;
};

const WORD = /[a-z_-][\w-]*/iy;
const HASH = /#[\da-f]{3,8}\b/iy;
/** A number and its unit in one, or `10red` would be read as red. */
const NUMBER = /[\d.]+(?:e[+-]?\d+)?[a-z%]*/iy;

/** What `pattern` finds right at `at`. */
const found = (pattern: RegExp, value: string, at: number): string | undefined => {
    pattern.lastIndex = at;
    return pattern.exec(value)?.[0];
};

/** What a colour, a `var()` or a `url()` is now; undefined for one that stays. */
type Answer = (colour: string) => string | undefined;

/** A piece of a value: where it ends, and what it is now where that is something else. */
interface Piece {
    readonly end: number;
    readonly now?: string | undefined;
}

const wordAt = (value: string, at: number, change: Answer): Piece => {
    const word = found(WORD, value, at);
    if (word === undefined) {
        return { end: at + 1 };
    }
    const name = word.toLowerCase();
    const open = at + word.length;
    if (value[open] !== `(`) {
        return { end: open, now: NAMES.has(name) ? change(word) : undefined };
    }
    const end = closing(value, open);
    if (COLOUR_FUNCTIONS.has(name) || name === `var` || name === `url` || name === `light-dark`) {
        return { end, now: change(value.slice(at, end)) };
    }
    // Any other function's own values: a gradient's stops, a drop shadow's colour.
    return { end, now: `${word}(${recoloured(value.slice(open + 1, end - 1), change)})` };
};

const pieceAt = (value: string, at: number, change: Answer): Piece => {
    const char = value[at] ?? ``;
    if (char === `"` || char === `'`) {
        const end = value.indexOf(char, at + 1);
        return { end: end === -1 ? value.length : end + 1 };
    }
    if (char === `#`) {
        const hash = found(HASH, value, at);
        return hash === undefined ? { end: at + 1 } : { end: at + hash.length, now: change(hash) };
    }
    if (/[a-z_-]/i.test(char)) {
        return wordAt(value, at, change);
    }
    return { end: at + (/\d/.test(char) ? (found(NUMBER, value, at)?.length ?? 1) : 1) };
};

/** Every colour in `value` as `change` answers it, and every `var()` and `url()` too. What it has no answer for stays. */
const recoloured = (value: string, change: Answer): string => {
    let out = ``;
    for (let at = 0; at < value.length;) {
        const { end, now } = pieceAt(value, at, change);
        out += now ?? value.slice(at, end);
        at = end;
    }
    return out;
};

const VARIABLE = /^var\(\s*(--[^\s,)]+)\s*(?:,([\s\S]*))?\)$/;
/** A colour whose channels are plain numbers and how opaque it is, a variable's (Tailwind's `rgb(1 2 3 / var(--opacity))`). */
const VARIABLE_ALPHA = /^(rgba?|hsla?)\(([^()/]*?)\s*[,/]\s*(var\([\s\S]*\))\s*\)$/i;

export interface Recolour {
    /** A colour as text, as `role` shows it in the dark; undefined to leave it as it is. */
    readonly colour: (text: string, role: Role) => string | undefined;
    /** All the colours of a value. */
    readonly value: (text: string, role: Role) => string;
    /** A colour on its own, read; undefined where only the page can say what it is. */
    readonly read: (text: string) => Lch | undefined;
}

export const recolour = (readColour: ReadColour, derived: Derived): Recolour => {
    // The same few dozen colours are most of any stylesheet.
    const known = new Map<string, Lch | undefined>();
    const read = (text: string): Lch | undefined => {
        if (known.has(text)) {
            return known.get(text);
        }
        const rgb = readRgb(text) ?? (text.includes(`var(`) ? undefined : readColour(text));
        const lch = rgb === undefined ? undefined : toLch(rgb);
        known.set(text, lch);
        return lch;
    };
    const made = new Map<string, string | undefined>();
    // Read for its lightness, not its use: a picture is a shape on something, whatever it is laid on.
    const drawn = (text: string): string | undefined => {
        const lch = read(text);
        return lch === undefined || lch.l > 0.6 || lch.c > 0.09 ? undefined : written(toRgb(dark(`ink`, lch)));
    };
    const ofVariable = (text: string, role: Role): string | undefined => {
        const variable = VARIABLE.exec(text);
        if (variable === null) {
            return undefined;
        }
        const [, name = ``, fallback] = variable;
        const own = derived(name, role);
        // One never seen set is set by what the engine keeps to itself, or not at all.
        const unset = own.isSet || fallback !== undefined ? undefined : darkCss(role, text);
        const otherwise = fallback === undefined ? unset : value(fallback, role);
        return otherwise === undefined ? `var(${own.name})` : `var(${own.name},${otherwise})`;
    };
    const ofOpacity = (text: string, role: Role): string | undefined => {
        const [, name = ``, channels = ``, alpha = ``] = VARIABLE_ALPHA.exec(text) ?? [];
        const lch = name === `` ? undefined : read(`${name}(${channels})`);
        if (lch === undefined) {
            return undefined;
        }
        const { r, g, b } = toRgb(dark(role, lch));
        return `rgb(${[r, g, b].map((channel) => Math.round(channel * 255)).join(` `)} / ${alpha})`;
    };
    const make = (text: string, role: Role): string | undefined => {
        if (/^url\(/i.test(text)) {
            return redrawn(text, drawn);
        }
        const varied = ofVariable(text, role) ?? ofOpacity(text, role);
        if (varied !== undefined) {
            return varied;
        }
        // The text's own colour is changed where it is given, and a pair is the page's to choose from, in the dark too.
        if (/currentcolor|^light-dark/i.test(text)) {
            return undefined;
        }
        if (text.includes(`var(`)) {
            return darkCss(role, text);
        }
        const lch = read(text);
        return lch === undefined ? undefined : written(toRgb(dark(role, lch)));
    };
    const colour = (text: string, role: Role): string | undefined => {
        // A variable's answer changes as more of the page is read.
        if (text.includes(`var(`)) {
            return make(text, role);
        }
        const key = `${role} ${text}`;
        if (!made.has(key)) {
            made.set(key, make(text, role));
        }
        return made.get(key);
    };
    const value = (text: string, role: Role): string => recoloured(text, (one) => colour(one, role));
    return { colour, value, read };
};

/** Whether a surface of this colour stays light in the dark, so that what is written on it has to stay dark. */
export const staysLight = (surface: Lch): boolean => surface.a > 0.5 && dark(`surface`, surface).l > LIGHT_SURFACE;
