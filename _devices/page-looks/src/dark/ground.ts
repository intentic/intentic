import { type Lch, readRgb, toLch, toRgb, written } from "./colour.js";
import { dark, GROUND, PLAIN_INK } from "./curves.js";
import { coloursOf } from "./fades.js";
import type { ReadColour } from "./values.js";

// WHAT A PAGE STANDS ON, and whether it is dark already. Both are read off the page as its own styles draw it, never off
// what it says of itself: a site that claims a dark look and shows a white page is a white page.

/** Below this a surface is a dark one, and above `LIGHT_INK` words are light ones. */
const DARK_SURFACE = 0.45;
const LIGHT_INK = 0.7;

export interface Ground {
    readonly isDark: boolean;
    /** What stands behind the page in the dark where it draws nothing there itself; undefined where it does. */
    readonly behind: string | undefined;
    /** What words are where it gives them no colour. */
    readonly ink: string | undefined;
}

const colourOf = (text: string, readColour: ReadColour): Lch | undefined => {
    const rgb = readRgb(text) ?? readColour(text);
    return rgb === undefined ? undefined : toLch(rgb);
};
const solid = (colour: Lch | undefined): colour is Lch => colour !== undefined && colour.a > 0.5;

/** The nine places a glance falls on. */
const PLACES = [0.15, 0.5, 0.85].flatMap((x) => [0.15, 0.5, 0.85].map((y) => [x, y] as const));

const surfaceAt = (page: Document, x: number, y: number, readColour: ReadColour): Lch | undefined => {
    for (let element = page.elementFromPoint(x, y); element !== null; element = element.parentElement) {
        const surface = colourOf(coloursOf(element).surface, readColour);
        // What dims a page behind a question is no page.
        if (surface !== undefined && surface.a > 0.9) {
            return surface;
        }
    }
    return undefined;
};

/** Called with the page as its own styles have it. */
export const groundOf = (page: Document, readColour: ReadColour): Ground => {
    const [root, body] = [coloursOf(page.documentElement), page.body === null ? undefined : coloursOf(page.body)];
    const own = colourOf(root.surface, readColour);
    const spread = body === undefined ? undefined : colourOf(body.surface, readColour);
    const surface = solid(own) ? own : solid(spread) ? spread : undefined;
    const ink = colourOf((body ?? root).ink, readColour);
    // The engine paints a dark sheet behind a page that says it can stand on one.
    const canvasIsDark = /\bdark\b/.test(getComputedStyle(page.documentElement).colorScheme) && matchMedia(`(prefers-color-scheme: dark)`).matches;
    const seen = PLACES.map(([x, y]) => surfaceAt(page, x * innerWidth, y * innerHeight, readColour)).filter(solid);
    const mostlyDark = seen.length >= 5 && seen.filter(({ l }) => l < DARK_SURFACE).length / seen.length > 0.7;
    const inkIsLight = ink !== undefined && ink.l > LIGHT_INK;
    const isDark =
        mostlyDark ||
        (surface === undefined
            ? canvasIsDark || (inkIsLight && seen.length === 0)
            : surface.l < DARK_SURFACE && (seen.length === 0 || inkIsLight || mostlyDark));
    return {
        isDark,
        // The body's colour is the window's, and stops being it once the root has one of its own.
        behind: solid(own) ? undefined : written(toRgb(solid(spread) ? dark(`surface`, spread) : GROUND)),
        ink: ink !== undefined && ink.l === 0 ? written(toRgb(PLAIN_INK)) : undefined,
    };
};
