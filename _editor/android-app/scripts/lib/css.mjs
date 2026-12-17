// Reads the editor's stylesheets and evaluates a value in them to a colour: a custom property, or a property of one rule
// (a button tier's plate), and the colours inside a shadow or a gradient. Only the syntax those files use is understood
// (var(), color-mix(), oklch(), rgb(), hex, transparent); anything else stops the run with its text, so a new construct
// in the CSS is a loud failure here, never a wrong colour in the app.
import { fromOklch, fromSrgb, mix, TRANSPARENT } from "./colour.mjs";

const blocks = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ``).matchAll(/([^{}]+)\{([^{}]*)\}/g);

/** Every `--name: value;` in `css`, in order, with the selector or at-rule of the block it sits in. */
export const declarations = (css) => {
    const found = [];
    for (const block of blocks(css)) {
        const scope = block[1].trim();
        for (const [, name, value] of block[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
            found.push({ scope, name, value: value.trim() });
        }
    }
    return found;
};

/** A selector with its whitespace made canonical: runs of it one space, and none beside a parenthesis or a comma. */
export const selector = (text) =>
    text
        .replace(/\s+/g, ` `)
        .replace(/\s*([(),])\s*/g, `$1`)
        .trim();

/**
 * The declarations of the rule whose selector is `wanted` (compared by {@link selector}): every property, custom or not,
 * as a Map. Where several blocks have that selector, later ones override earlier ones, as the cascade does within one
 * sheet. A selector no block has stops the run, so a renamed rule is a loud failure.
 */
export const rule = (css, wanted) => {
    const key = selector(wanted);
    let found;
    for (const block of blocks(css)) {
        if (selector(block[1]) !== key) {
            continue;
        }
        found ??= new Map();
        for (const [, name, value] of block[2].matchAll(/([\w-]+)\s*:\s*([^;]+);/g)) {
            found.set(name, value.trim());
        }
    }
    if (found === undefined) {
        throw new Error(`no rule for ${key}`);
    }
    return found;
};

// The arguments of a function call whose name is already consumed: the text up to its matching parenthesis, split on
// the commas at its own level.
const argumentsOf = (text, open) => {
    let depth = 0;
    let start = open + 1;
    const parts = [];
    for (let i = open; i < text.length; i++) {
        const char = text[i];
        if (char === `(`) {
            depth++;
        } else if (char === `)` && --depth === 0) {
            parts.push(text.slice(start, i).trim());
            return { parts, end: i + 1 };
        } else if (char === `,` && depth === 1) {
            parts.push(text.slice(start, i).trim());
            start = i + 1;
        }
    }
    throw new Error(`unbalanced parentheses in ${text}`);
};

const call = (text, name) => {
    if (!text.startsWith(`${name}(`)) {
        return undefined;
    }
    const { parts, end } = argumentsOf(text, name.length);
    if (text.slice(end).trim() !== ``) {
        throw new Error(`trailing text after ${name}(): ${text}`);
    }
    return parts;
};

const unit = (token) => (token.endsWith(`%`) ? Number(token.slice(0, -1)) / 100 : Number(token));

// One color-mix() operand: a colour with an optional percentage before or after it.
const operand = (text, evaluate) => {
    const before = text.match(/^([\d.]+%)\s+([\s\S]+)$/);
    if (before !== null) {
        return { share: unit(before[1]), colour: evaluate(before[2]) };
    }
    const after = text.match(/^([\s\S]+?)\s+([\d.]+%)$/);
    if (after !== null) {
        return { colour: evaluate(after[1]), share: unit(after[2]) };
    }
    return { colour: evaluate(text) };
};

const hexColour = (text) => {
    const digits = text.slice(1);
    const full = digits.length <= 4 ? [...digits].map((d) => d + d).join(``) : digits;
    if (!/^[\da-f]{6}([\da-f]{2})?$/i.test(full)) {
        throw new Error(`not a hex colour: ${text}`);
    }
    const bytes = full.match(/../g).map((pair) => Number.parseInt(pair, 16) / 255);
    return fromSrgb(bytes.slice(0, 3), bytes[3] ?? 1);
};

// A custom property can contain just the channels of an rgb() colour, or a full colour.
const resolveValue = (text, lookup, seen, literal) => {
    const value = text.trim();
    const variable = call(value, `var`);
    if (variable === undefined) {
        return literal(value, seen);
    }
    const [name, fallback] = variable;
    if (seen.has(name)) {
        throw new Error(`${name} refers to itself`);
    }
    const found = lookup(name) ?? fallback;
    if (found === undefined) {
        throw new Error(`${name} is not declared`);
    }
    return resolveValue(found, lookup, new Set([...seen, name]), literal);
};

// An rgb() or rgba() colour, in either syntax: `rgb(255 246 228 / 0.06)` or `rgba(201, 160, 92, 0.1)`.
const rgbColour = (parts, lookup, seen) => {
    const [channels, slashed] = (parts.length === 1 ? parts[0] : parts.join(` `)).split(`/`).map((part) => part.trim());
    const numbers = resolveValue(channels, lookup, seen, (value) => value).split(/\s+/);
    const alpha = slashed ?? numbers[3];
    const rgb = numbers.slice(0, 3).map((n) => (n.endsWith(`%`) ? unit(n) : Number(n) / 255));
    const opacity = alpha === undefined ? 1 : unit(alpha);
    if (rgb.length !== 3 || !rgb.every(Number.isFinite) || !Number.isFinite(opacity)) {
        throw new Error(`invalid rgb() colour: ${parts.join(`, `)}`);
    }
    return fromSrgb(rgb, opacity);
};

/** The top-level comma-separated parts of a value: the layers of a shadow, the arguments after a gradient's name. */
export const layers = (text) => argumentsOf(`(${text})`, 0).parts;

/**
 * Evaluates `text` to a colour, looking custom properties up with `lookup(name)`, which returns the raw value text
 * of a declaration (or undefined).
 */
export const evaluate = (text, lookup, seen = new Set()) => resolveValue(text, lookup, seen, (value, next) => evaluateColour(value, lookup, next));

const evaluateColour = (value, lookup, seen) => {
    const recurse = (inner) => evaluate(inner, lookup, seen);
    const mixed = call(value, `color-mix`);
    if (mixed !== undefined) {
        const [space, first, second] = mixed;
        const a = operand(first, recurse);
        const b = operand(second, recurse);
        return mix(space.replace(/^in\s+/, ``), a.colour, a.share, b.colour, b.share);
    }
    const oklch = call(value, `oklch`);
    if (oklch !== undefined) {
        const [channels, alpha] = oklch[0].split(`/`).map((part) => part.trim());
        const [l, c, h] = channels.split(/\s+/).map(unit);
        return fromOklch(l, c, h, alpha === undefined ? 1 : unit(alpha));
    }
    const rgb = call(value, `rgb`) ?? call(value, `rgba`);
    if (rgb !== undefined) {
        return rgbColour(rgb, lookup, seen);
    }
    if (value.startsWith(`#`)) {
        return hexColour(value);
    }
    if (value === `transparent`) {
        return TRANSPARENT;
    }
    throw new Error(`no colour reading for ${value}`);
};

// A value's top-level words: split on whitespace outside parentheses, so `0 1px rgb(6 4 2 / 0.4)` is three.
const words = (text) => {
    const found = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i <= text.length; i++) {
        const char = text[i];
        if (char === `(`) {
            depth++;
        } else if (char === `)`) {
            depth--;
        } else if ((char === undefined || /\s/.test(char)) && depth === 0) {
            if (i > start) {
                found.push(text.slice(start, i));
            }
            start = i + 1;
        }
    }
    return found;
};

// The layers of a list-valued property (a shadow, a background), a layer that is only `var(--x)` replaced by the layers
// --x holds, as `box-shadow: var(--ui-lip), var(--ui-drop-sm)` composes whole shadows.
const flatLayers = (text, lookup) =>
    layers(text).flatMap((layer) => {
        const only = call(layer, `var`);
        if (only === undefined) {
            return [layer];
        }
        const value = lookup(only[0]) ?? only[1];
        if (value === undefined) {
            throw new Error(`${only[0]} is not declared`);
        }
        return flatLayers(value, lookup);
    });

const LENGTH = /^-?[\d.]+(px|rem|em)?$/;

/**
 * Each layer of a box-shadow: `{ inset, lengths, colour }`, lengths in the order CSS writes them (x, y, blur, spread)
 * as written.
 */
export const shadows = (text, lookup) =>
    flatLayers(text, lookup).map((layer) => {
        const parts = words(layer);
        const colour = parts.filter((part) => part !== `inset` && !LENGTH.test(part));
        if (colour.length !== 1) {
            throw new Error(`no one colour in the shadow ${layer}`);
        }
        return { inset: parts.includes(`inset`), lengths: parts.filter((part) => LENGTH.test(part)), colour: evaluate(colour[0], lookup) };
    });

const GRADIENTS = [`linear-gradient`, `radial-gradient`, `repeating-linear-gradient`];

/**
 * A gradient's colour stops, `{ colour, at }` with `at` the stop's positions as written (none, one or two), for the
 * first gradient layer of `text`. Its direction or shape, the first argument when that is not a colour, is skipped.
 */
export const stops = (text, lookup) => {
    const [first] = flatLayers(text, lookup);
    const name = GRADIENTS.find((gradient) => first.startsWith(`${gradient}(`));
    if (name === undefined) {
        throw new Error(`not a gradient: ${first}`);
    }
    const parts = call(first, name);
    const geometry = /^(to\s|-?[\d.]+(deg|turn)$|circle|ellipse|[\d.]+(px|%)\s)/.test(parts[0]) || parts[0].includes(` at `);
    return parts.slice(geometry ? 1 : 0).map((stop) => {
        const [colour, ...at] = words(stop);
        return { colour: evaluate(colour, lookup), at };
    });
};
