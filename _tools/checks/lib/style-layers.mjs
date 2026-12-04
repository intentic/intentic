// What vue-style-layers reads a component for: a cascade layer declared in its own stylesheet. Tailwind's utilities sit
// in `@layer utilities`, and unlayered CSS beats every layer, which is what lets a component's own rule and a utility
// class meet on one element predictably. A `@layer` inside an SFC moves its rules into a layer (or declares the order of
// layers) from wherever that component happens to load, so the cascade the whole app shares is reordered by one file.
// Kept apart from the check so its suite can feed it text.

const lineOf = (text, index) => text.slice(0, index).split(`\n`).length;
const blanked = (comment) => comment.replace(/[^\n]/g, ` `);

// A top-level `<style>` block starts its line, as the SFC parser reads one; a `<style>` mid-line is a string or markup.
const STYLE_BLOCK = /^<style\b[^>]*>([\s\S]*?)^<\/style>/gm;
const CLOSING = `</style>`.length;

/** The 1-based line of each `@layer` in `source`'s `<style>` blocks; CSS comments, the template and the scripts are not read. */
export const layersInStyles = (source) =>
    [...source.matchAll(STYLE_BLOCK)].flatMap((block) => {
        const start = block.index + block[0].length - CLOSING - block[1].length;
        const css = block[1].replace(/\/\*[\s\S]*?\*\//g, blanked);
        return [...css.matchAll(/@layer\b/g)].map((layer) => lineOf(source, start + layer.index));
    });
