// What the agent reads about the picks: the person's words first, then each pick numbered as on its image, with what
// finds it again. A line the agent cannot act on (a selector without its element, a box without its unit) is a pick lost.
import type { InspectedElement } from "@intentic/sandbox-contract/browser-wire";
import { boxWords, describePicks, pickLabel, type ElementPick, type RegionPick } from "./pointNotes";

const PAGE = { url: `https://acme.test/checkout`, title: `Checkout · acme`, viewport: { width: 1280, height: 800 } };

const element = (over: Partial<InspectedElement> = {}): InspectedElement => ({
    tag: `button`,
    role: `button`,
    name: `Subscribe`,
    text: `Subscribe`,
    selector: `form > button.pay`,
    locator: `getByRole('button', { name: 'Subscribe' })`,
    bounds: { x: 760, y: 370, width: 420, height: 46 },
    ...over,
});

const elementPick = (over: Partial<ElementPick> = {}): ElementPick => ({ kind: `element`, ...PAGE, element: element(), note: ``, ...over });
const regionPick = (over: Partial<RegionPick> = {}): RegionPick => ({ kind: `region`, ...PAGE, rect: { x: 80, y: 300, width: 480, height: 120.4 }, note: ``, ...over });

test(`a pick is named by its role and name, an area by its size`, () => {
    expect(pickLabel(elementPick())).toBe(`button "Subscribe"`);
    expect(pickLabel(elementPick({ element: element({ role: undefined, name: undefined }) }))).toBe(`button`);
    expect(pickLabel(regionPick())).toBe(`area 480×120`);
    expect(boxWords({ x: 1.4, y: 2.6, width: 30, height: 20 })).toBe(`1,3 30×20`);
});

test(`the message leads with the person's note, names the page once, and lists every pick in order`, () => {
    const text = describePicks(
        [elementPick({ note: ` the colour is off ` }), regionPick({ note: `this layout breaks` })],
        `  Fix these two  `,
        [`point-1.png`, `point-2.png`],
    );
    expect(text).toBe(
        [
            `Fix these two`,
            ``,
            `Pointed out in the live browser, on Checkout · acme — https://acme.test/checkout (viewport 1280×800). Boxes are x,y width×height in CSS px from the viewport's top-left.`,
            ``,
            `1. button "Subscribe" <button> — the colour is off`,
            "   selector: `form > button.pay`",
            "   locator: `page.getByRole('button', { name: 'Subscribe' })`",
            `   box: 760,370 420×46`,
            `2. area 480×120 — this layout breaks`,
            `   box: 80,300 480×120`,
            ``,
            `Attached: point-1.png, point-2.png, each pick outlined and numbered.`,
        ].join(`\n`),
    );
});

test(`an element's text is said when it differs from its name, and its frame when it is in one`, () => {
    const text = describePicks([elementPick({ element: element({ name: `Pay`, text: `Pay $49.00`, frame: `https://js.stripe.test/frame` }) })], ``, []);
    expect(text).toContain(`1. button "Pay" <button>\n   text: "Pay $49.00"\n`);
    expect(text).toContain(`   in frame: https://js.stripe.test/frame`);
    expect(text).not.toContain(`Attached`);
});

test(`a pick on another page than the first says which`, () => {
    const text = describePicks([elementPick(), regionPick({ url: `https://acme.test/pricing` })], ``, []);
    expect(text).toContain(`2. area 480×120\n   page: https://acme.test/pricing\n`);
});

test(`a selector holding backticks is still one piece of code`, () => {
    expect(describePicks([elementPick({ element: element({ selector: "[title=\"a`b\"]" }) })], ``, [])).toContain("   selector: `` [title=\"a`b\"] ``");
});

test(`with nothing picked, only the note is said`, () => {
    expect(describePicks([], ` hello `, [])).toBe(`hello`);
});
