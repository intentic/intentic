import "@intentic/testing/dom";
import { Row } from "@intentic/ui";
import { h, nextTick } from "vue";
import { mounting } from "../../testing/mounting";

const mount = mounting();
const TITLE_X = 33;

const measure = Element.prototype.getBoundingClientRect;
beforeAll(() => {
    // The title's column stands past the icon; everything else starts at the row's edge.
    Element.prototype.getBoundingClientRect = function (this: Element) {
        return this.matches(`.flex-1`) ? new DOMRect(TITLE_X, 0, 200, 20) : new DOMRect(0, 0, 300, 20);
    };
});
afterAll(() => {
    Element.prototype.getBoundingClientRect = measure;
});

const row = (name: string): HTMLElement =>
    mount({ render: () => h(Row, { title: name, icon: `bolt`, indent: true }, { below: () => h(`button`, `Fix`) }) });
const indentUnder = (host: HTMLElement): string | undefined => host.querySelector<HTMLElement>(`button`)?.parentElement?.style.paddingInlineStart;

// What stands under a row's title starts where the title does, from the first the row is seen: it kept to the row's edge
// until something drew the row again, and the inbox's buttons jumped in seconds after they could be pressed.
it(`puts what is under a row's title in line with it, though nothing draws the row again`, async () => {
    const first = row(`first`);
    await nextTick();
    expect(indentUnder(first)).toBe(`${TITLE_X}px`);
    // The next row like it is drawn there to begin with.
    expect(indentUnder(row(`second`))).toBe(`${TITLE_X}px`);
});
