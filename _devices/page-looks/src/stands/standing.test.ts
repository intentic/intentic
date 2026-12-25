import "@intentic/testing/dom";
import { type Came, Standing, type Stands } from "./standing.js";

// Nothing is laid out in the test's page: what scrolls says where it is told to go, as far as it is said to be high.
const scrolls = (element: Element, high: () => number): void => {
    Object.assign(element, {
        scrollTo: ({ left, top }: { readonly left: number; readonly top: number }) => {
            element.scrollLeft = left;
            // A hair short, as an engine that draws at a scale of its own is.
            element.scrollTop = Math.max(0, Math.min(top, high()) - short);
        },
    });
};
let high = 10_000;
let short = 0;
Object.defineProperty(document, `scrollingElement`, { configurable: true, value: document.documentElement });
scrolls(document.documentElement, () => high);
for (const [name, side] of [
    [`scrollY`, `scrollTop`],
    [`scrollX`, `scrollLeft`],
] as const) {
    Object.defineProperty(globalThis, name, { configurable: true, get: () => document.documentElement[side] });
}

const standing = (): { readonly page: Standing; readonly said: Stands[] } => {
    const said: Stands[] = [];
    const page = new Standing((word) => said.push(word));
    page.listen();
    return { page, said };
};
const came = (stood: Came[`stood`], more: Partial<Came> = {}): Came => ({ page: location.href, storage: [], stood: stood ?? null, ...more });

describe(`how a page stands`, () => {
    afterEach(() => {
        jest.useRealTimers();
    });
    beforeEach(() => {
        jest.useFakeTimers();
        document.body.innerHTML = `<main id="list"></main><input id="note">`;
        scrolls(document.getElementById(`list`) ?? document.body, () => 5000);
        document.documentElement.scrollTop = 0;
        sessionStorage.clear();
        high = 10_000;
        short = 0;
    });

    it(`is said of each document as it begins, and after it was scrolled, once`, () => {
        const { page, said } = standing();
        page.begin(undefined);
        expect(said).toEqual([{ say: `stands`, page: location.href, stood: { scroll: [0, 0], parts: [], fields: [] }, unsent: false }]);
        const list = document.getElementById(`list`);
        document.documentElement.scrollTop = 420;
        Object.assign(list ?? {}, { scrollTop: 90 });
        dispatchEvent(new Event(`scroll`));
        list?.dispatchEvent(new Event(`scroll`));
        jest.advanceTimersByTime(500);
        dispatchEvent(new Event(`pagehide`));
        expect(said.length).toBe(2);
        expect(said[1]?.stood).toEqual({ scroll: [0, 420], parts: [{ at: `[id="list"]`, scroll: [0, 90] }], fields: [] });
    });

    it(`is said again of a page the engine held on to and shows once more`, () => {
        const { page, said } = standing();
        page.begin(undefined);
        document.documentElement.scrollTop = 420;
        dispatchEvent(new Event(`pagehide`));
        const shown = (persisted: boolean) => dispatchEvent(Object.assign(new Event(`pageshow`), { persisted }));
        shown(false);
        expect(said.length).toBe(2);
        shown(true);
        expect(said.length).toBe(3);
        expect(said[2]).toEqual(said[1]);
    });

    it(`stands where it was taken to, however often it comes back, until it is scrolled`, () => {
        const { page, said } = standing();
        short = 1;
        page.begin(came({ scroll: [0, 900], parts: [], fields: [] }));
        jest.advanceTimersByTime(700);
        expect(document.documentElement.scrollTop).toBe(899);
        expect(said.at(-1)?.stood.scroll).toEqual([0, 900]);
        document.documentElement.scrollTop = 950;
        dispatchEvent(new Event(`scroll`));
        dispatchEvent(new Event(`pagehide`));
        expect(said.at(-1)?.stood.scroll).toEqual([0, 950]);
    });

    it(`comes back as it was, as soon as the page is high enough`, () => {
        const { page, said } = standing();
        high = 100;
        const stood = { scroll: [0, 2400], parts: [{ at: `[id="list"]`, scroll: [0, 300] }], fields: [{ at: `[id="note"]`, value: `half a` }] } as const;
        page.begin(came(stood, { storage: [[`cart`, `3`]] }));
        expect(sessionStorage.getItem(`cart`)).toBe(`3`);
        expect(said[0]).toEqual({ say: `stands`, page: location.href, stood, unsent: true });
        jest.advanceTimersByTime(300);
        expect(document.documentElement.scrollTop).toBe(100);
        // Nothing half-way is said to be how it stands.
        dispatchEvent(new Event(`pagehide`));
        expect(said.length).toBe(1);
        high = 10_000;
        jest.advanceTimersByTime(700);
        expect(document.documentElement.scrollTop).toBe(2400);
        expect(document.getElementById(`list`)?.scrollTop).toBe(300);
        expect(document.querySelector<HTMLInputElement>(`#note`)?.value).toBe(`half a`);
        expect(said.at(-1)).toEqual({ say: `stands`, page: location.href, stood, unsent: true });
    });

    it(`gives another page of the site what the tab kept, and nothing else, and another site nothing`, () => {
        const stood = { scroll: [0, 700], parts: [], fields: [] } as const;
        const { page } = standing();
        page.begin(came(stood, { page: `${location.origin}/elsewhere`, storage: [[`a`, `1`]] }));
        jest.advanceTimersByTime(200);
        expect(document.documentElement.scrollTop).toBe(0);
        expect(sessionStorage.getItem(`a`)).toBe(`1`);
        sessionStorage.clear();
        standing().page.begin(came(stood, { page: `https://other.test/`, storage: [[`a`, `1`]] }));
        expect(sessionStorage.length).toBe(0);
    });

    it(`leaves what the site has kept since as it is`, () => {
        sessionStorage.setItem(`a`, `new`);
        standing().page.begin(came(null, { storage: [[`a`, `old`], [`b`, `old`]] }));
        expect([sessionStorage.getItem(`a`), sessionStorage.length]).toEqual([`new`, 1]);
    });
});
