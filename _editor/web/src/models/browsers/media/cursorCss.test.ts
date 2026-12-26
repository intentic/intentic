// The pointer's look over castd's picture: a keyword as it is, the X cursor's own image at the screen's density with its
// hotspot in CSS px, a dot of this computer's own where that computer hides its pointer, and nothing from the wire that
// could break out of the declaration.
import { cursorCss, DOT_CURSOR, saysHidden } from "./cursorCss";

const PNG = `iVBORw0KGgo=`;

it("shows the X cursor's image at its own size, hotspot as sent, keyword behind it", () => {
    expect(cursorCss({ png: PNG, hotX: 4, hotY: 7, css: `pointer` }, 1, true)).toBe(`url("data:image/png;base64,${PNG}") 4 7, pointer`);
});

it("takes nothing from the wire that could leave the url or the declaration", () => {
    expect(cursorCss({ png: `abc") ; background: red; ("`, css: `move` }, 1, true)).toBe(`move`);
    expect(cursorCss({ css: `pointer; color: red` }, 1, true)).toBe(`default`);
});

it("gives the person a dot of their own where the computer hides its pointer, never no pointer at all", () => {
    expect(saysHidden({ css: `none` })).toBe(true);
    expect(cursorCss({ css: `none` }, 2, true)).toBe(DOT_CURSOR);
    // An image beside `none` is the computer's to show; the keyword only stands behind it.
    expect(saysHidden({ css: `none`, png: PNG })).toBe(false);
    expect(cursorCss({ css: `none`, png: PNG, hotX: 0, hotY: 0 }, 1, true)).toBe(`url("data:image/png;base64,${PNG}") 0 0, none`);
    expect(DOT_CURSOR).toMatch(/^url\("data:image\/svg\+xml,[^")]+"\) 5 5, crosshair$/u);
});
