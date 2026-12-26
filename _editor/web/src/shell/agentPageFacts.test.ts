// What counts as a fault of the layout, on boxes given by hand: what sticks out of the window with no way to reach it,
// words a box cuts, controls with no name; and not the ways the app says "there is more".
import "@intentic/testing/dom";
import { pageFacts } from "./agentPageFacts";

type Box = readonly [left: number, top: number, width: number, height: number];
const boxOf = (element: Element | null): DOMRect => {
    const own = element?.getAttribute(`data-box`)?.split(`,`).map(Number) as Box | undefined;
    return own === undefined ? new DOMRect(0, 0, 100, 20) : new DOMRect(...own);
};

// jsdom lays nothing out: an element's box is its `data-box`, and its words are drawn as wide as its `data-words` says.
beforeAll(() => {
    Object.defineProperty(Element.prototype, `getBoundingClientRect`, {
        configurable: true,
        value(this: Element) {
            return boxOf(this);
        },
    });
    Object.defineProperty(Element.prototype, `getClientRects`, {
        configurable: true,
        value(this: Element) {
            return [boxOf(this)];
        },
    });
    Object.defineProperty(Element.prototype, `checkVisibility`, { configurable: true, value: () => true });
    Object.defineProperty(Range.prototype, `getBoundingClientRect`, {
        configurable: true,
        value(this: Range) {
            const at = this.startContainer as Element;
            const box = boxOf(at);
            return new DOMRect(box.left, box.top, Number(at.getAttribute(`data-words`) ?? box.width), box.height);
        },
    });
    Object.assign(globalThis, { innerWidth: 400, innerHeight: 800 });
});

const draw = (html: string) => {
    document.body.innerHTML = html;
    return pageFacts();
};

it("says what sticks out of the window and by how much, once for the outermost, unless a scroller holds it", () => {
    expect(draw(`<nav aria-label="Tabs" data-box="0,0,460,40"><button data-box="380,0,80,40">Last</button></nav>`).outside).toEqual([
        `nav "Tabs" by 60px`,
    ]);
    expect(draw(`<div style="overflow-x:auto"><nav aria-label="Tabs" data-box="0,0,460,40"></nav></div>`).outside).toEqual([]);
    // Wholly outside is parked there.
    expect(draw(`<aside aria-label="Drawer" data-box="400,0,300,800"></aside>`).outside).toEqual([]);
});

it("says which words a box cuts, and not one that ends in an ellipsis", () => {
    const words = (style: string): string =>
        `<div data-box="0,0,100,20" style="overflow-x:hidden;overflow-y:hidden;${style}"><span data-box="0,0,100,20" data-words="140">Unpublished changes</span></div>`;
    expect(draw(words(``)).cut).toEqual([`"Unpublished changes" by 40px`]);
    expect(draw(words(`text-overflow:ellipsis`)).cut).toEqual([]);
});

it("says where a control with no name is", () => {
    expect(draw(`<section aria-label="Speaks through"><button><svg></svg></button><button aria-label="Remove"></button></section>`).unnamed).toEqual([
        `button in Speaks through`,
    ]);
});
