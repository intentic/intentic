import "@intentic/testing/dom";
import { Names } from "./names.js";

const rows = (count: number, html: string): Element => {
    document.body.innerHTML = `<ul>${html.repeat(count)}</ul>`;
    // SAFETY: just written.
    return document.body.firstElementChild as Element;
};
/** Reads all in `from` as the page is read: the places for adverts among it. */
const read = (names: Names, from: Element): Element[] => [...names.in(from)].filter((one) => names.read(one));

describe(`what a page calls its elements`, () => {
    it(`is told once, each word of a class by itself`, () => {
        const names = new Names(true);
        read(names, rows(2, `<li id="one" class=" row\n  big row "></li><li class="row"></li><li class="" id=""></li>`));
        expect(names.hasFresh).toBe(true);
        expect(names.take()).toEqual({ classes: [`row`, `big`], ids: [`one`] });
        read(names, rows(1, `<li id="two" class="big small"></li>`));
        expect(names.take()).toEqual({ classes: [`small`], ids: [`two`] });
        expect(names.hasFresh).toBe(false);
    });

    it(`is read of nobody's but still says what a place is, where no list asks`, () => {
        const names = new Names(false);
        const places = read(
            names,
            rows(1, `<li class="row"></li><li class="ad-slot"></li><li id="div-gpt-ad-1" class="row"></li><ad-box id="x"></ad-box>`),
        );
        expect(places.map(({ localName, id }) => `${localName}#${id}`)).toEqual([`li#`, `li#div-gpt-ad-1`, `ad-box#x`]);
        expect(names.hasFresh).toBe(false);
    });

    it(`is asked no more of what is on most elements, and still of all else`, () => {
        const names = new Names(true);
        read(names, rows(100, `<li class="row"><b class="cell"></b><i class="ad-slot"></i></li>`));
        names.take();
        const next = rows(
            1,
            `<li class="row"><b class="cell"></b><i class="ad-slot"></i></li>
             <li class="row"><b class="cell new"></b></li><li class="row" id="own"></li><p class="row"></p><ad-place class="row"></ad-place>`,
        );
        expect([...names.in(next)].map((one) => one.outerHTML)).toEqual([
            `<i class="ad-slot"></i>`,
            `<b class="cell new"></b>`,
            `<li class="row" id="own"></li>`,
            `<p class="row"></p>`,
            `<ad-place class="row"></ad-place>`,
        ]);
        expect(read(names, next).map(({ localName }) => localName)).toEqual([`i`, `ad-place`]);
        expect(names.take()).toEqual({ classes: [`new`], ids: [`own`] });
    });

    it(`is left out as it is written, whatever signs are in it`, () => {
        const names = new Names(true);
        const signs = `md:w-1/2 a&quot;b\n[&amp;>*]:p-2 9x`;
        read(names, rows(100, `<li class="${signs}"></li>`));
        expect(names.in(rows(3, `<li class="${signs}"></li>`))).toHaveLength(0);
        expect(names.in(rows(3, `<li class="${signs} "></li>`))).toHaveLength(3);
    });
});
