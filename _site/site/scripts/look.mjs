// @ts-check
// The look the site wears, for what is drawn outside a page: the sharing cards and the palette check. The reading is
// src/lib/look/look.ts, over the same stylesheets the pages are built from.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { lookColour, lookTokens, wornLooks } from "../src/lib/look/look.ts";

const styles = new URL("../src/styles/", import.meta.url);

/** @type {Record<string, string>} */
export const sheets = Object.fromEntries(
    readdirSync(new URL("looks/", styles))
        .filter((file) => file.endsWith(".css"))
        .map((file) => [file.replace(/\.css$/u, ""), readFileSync(new URL(`looks/${file}`, styles), "utf8")]),
);

export const worn = wornLooks(readFileSync(new URL("look.css", styles), "utf8"));

// A card is one picture for every reader, so a site with a look by day and one by night shares the first it names.
const [first] = worn;
if (first === undefined) {
    throw new Error("src/styles/look.css imports no look");
}
export const CARD_LOOK = first.look;
const tokens = lookTokens(CARD_LOOK, sheets);

/**
 * A token of the card's look as a hex, for a renderer that knows no CSS variables. What lets light through is painted over
 * the canvas first.
 * @param {string} name
 */
export const colour = (name) => lookColour(tokens, name);

/**
 * The same, thinned.
 * @param {string} name
 * @param {number} alpha
 */
export const wash = (name, alpha) => {
    const hex = colour(name);
    const [red, green, blue] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
    return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
};

/** The look's picture at its full size. */
export const PLATE = fileURLToPath(new URL(`../src/assets/plate/${CARD_LOOK}.png`, import.meta.url));
/** @param {string} name one of the look's screenshots */
export const shotFile = (name) => fileURLToPath(new URL(`../src/assets/product/${CARD_LOOK}/${name}.webp`, import.meta.url));
