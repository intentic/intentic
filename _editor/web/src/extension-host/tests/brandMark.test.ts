// The subpath, not the barrel: brandMark.ts is a string gate and an encoder, and `@intentic/ui` would drag the whole
// component graph (and a `window`) into a node-environment suite.
import { artSrc } from "@intentic/ui/brand-mark";

// What a registry row is allowed to paint. `art` is the one mark tier whose document comes from a stranger, arriving as
// a whole document rather than a name to look up.
//
// Safety is not this function's to hold: the document goes to an <img>, where the browser refuses script and external
// references regardless. What is asserted is that the gate never paints a hole: a string that would show a broken-image
// glyph must answer `undefined` so the ladder drops to a tier with something real to draw.
//
// Encoding is asserted because it fails silently: `#` in a fill opens a URL fragment, and unescaped it truncates the
// data URI at the first colour, which is a subtly wrong tile rather than a broken one.

const MARK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#6C4FE0"/></svg>`;

it.each([
    [`a drawn mark`, MARK],
    [`a prolog first`, `<?xml version="1.0"?>${MARK}`],
    [`a comment first`, `<!-- drawn by hand -->${MARK}`],
    [`whitespace around it`, `\n  ${MARK}\n`],
])(`artSrc draws %s, every colour past its first escaped`, (_label, document) => {
    const src = artSrc(document) ?? ``;
    expect(src).toStartWith(`data:image/svg+xml,`);
    expect(src).not.toContain(`#`);
    expect(decodeURIComponent(src)).toContain(MARK);
});

it.each([
    [`nothing declared`, undefined],
    [`whitespace only`, `   \n `],
    [`a URL, in the field that takes a document`, `https://example.com/mark.svg`],
    [`a document truncated mid-attribute`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect fill="#6C`],
    [`a document truncated just short of its close`, `<svg xmlns="http://www.w3.org/2000/svg"><rect width="32" height="32"/>`],
    [`an empty root, which paints an invisible tile`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"/>`],
    [`an empty paired root, which also paints an invisible tile`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">   </svg>`],
    [`markup that is not SVG`, `<html><body>nope</body></html>`],
    [`a mark carrying script`, `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`],
])(`artSrc leaves the tier below to draw for %s`, (_label, value) => {
    expect(artSrc(value)).toBeUndefined();
});
