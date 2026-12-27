import "@intentic/testing/dom";
import { Veil } from "./veil.js";

const shown = (...ids: readonly string[]): void => {
    jest.spyOn(Element.prototype, `getClientRects`).mockImplementation(function rects(this: Element) {
        // SAFETY: only its length is read.
        return { length: ids.includes(this.id) ? 1 : 0 } as DOMRectList;
    });
};

describe(`the veil over notices about cookies`, () => {
    let text: string;
    beforeEach(() => {
        text = ``;
        jest.spyOn(CSSStyleSheet.prototype, `replaceSync`).mockImplementation((rules: string) => void (text = rules));
        document.body.innerHTML = `<div id="a" class="a"></div><div id="b" class="b"></div>`;
    });
    afterEach(() => jest.restoreAllMocks());

    it(`takes away what nobody answered, and what comes later too`, () => {
        const veil = new Veil((rules) => rules);
        veil.add([`.a`]);
        expect(text).toBe(`.a{opacity:0!important;pointer-events:none!important}`);
        veil.lift(false);
        veil.add([`.b`]);
        expect(text).toBe(`.a{display:none!important}\n.b{display:none!important}`);
    });

    it(`gives the site its notice back once it was told no, but for one that stays on`, () => {
        const veil = new Veil((rules) => rules);
        veil.add([`.a`, `.b`, `:not-known(`]);
        shown(`b`);
        veil.lift(true);
        expect(text).toBe(`.b{display:none!important}`);
        // What the person opens now is theirs to see.
        veil.add([`.a`]);
        veil.lift(false);
        expect(text).toBe(`.b{display:none!important}`);
    });
});
