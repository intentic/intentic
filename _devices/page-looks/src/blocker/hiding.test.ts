import "@intentic/testing/dom";
import { type Given, Hiding } from "./hiding.js";
import { reader, type Rule } from "./procedural.js";

const found = (rule: Rule): string[] | undefined => {
    const read = reader(rule);
    return read === undefined ? undefined : [...read()].map(({ id }) => id);
};
const css = (arg: string) => ({ type: `css-selector`, arg });

describe(`a rule no selector says`, () => {
    beforeEach(() => {
        document.body.innerHTML = `
            <section id="a"><div id="b"><p id="c">Sponsored</p></div></section>
            <section id="d"><div id="e"><p id="f">Sponsored by nobody</p></div></section>
            <aside id="g" data-ad-slot="top"><b id="h">x</b></aside>`;
    });

    it(`goes from words up to the box around them`, () => {
        expect(found({ selector: [css(`p`), { type: `has-text`, arg: `/^Sponsored$/` }, { type: `upward`, arg: `2` }] })).toEqual([`a`]);
        expect(found({ selector: [css(`p`), { type: `has-text`, arg: `Sponsored` }, { type: `upward`, arg: `section` }] })).toEqual([`a`, `d`]);
    });

    it(`goes on from what it found: under it, or it alone`, () => {
        expect(found({ selector: [css(`section`), { type: `has-text`, arg: `nobody` }, css(` p`)] })).toEqual([`f`]);
        expect(found({ selector: [css(`section`), { type: `has-text`, arg: `nobody` }, css(`> div`)] })).toEqual([`e`]);
        expect(found({ selector: [css(`section`), { type: `has-text`, arg: `Sponsored` }, css(`#d`)] })).toEqual([`d`]);
    });

    it(`finds by attribute and by length`, () => {
        expect(found({ selector: [css(`aside`), { type: `matches-attr`, arg: `"/-slot$/"="top"` }] })).toEqual([`g`]);
        expect(found({ selector: [css(`p`), { type: `min-text-length`, arg: `12` }] })).toEqual([`f`]);
    });

    it(`is left out whole where a step of it is not known`, () => {
        expect(found({ selector: [css(`p`), { type: `watch-attr`, arg: `x` }] })).toBe(undefined);
        expect(found({ selector: [css(`p:nonsense(`)] })).toBe(undefined);
    });
});

describe(`a page with adverts on it`, () => {
    // The page is looked at again on a timer, and what that asks is answered after it.
    const settled = async (): Promise<void> => {
        for (let look = 0; look < 4; look += 1) {
            await Promise.resolve();
            jest.advanceTimersByTime(60);
            await Promise.resolve();
        }
    };
    const given: Given = { hide: [`.house-ad`, `:not-known(`], anywhere: [], rules: [], generic: true, tells: false };
    // The mark is another word on each page.
    const mark = (id: string): boolean => [...(document.querySelector(`#${id}`)?.attributes ?? [])].some(({ name }) => /^data-[a-z]{8}$/.test(name));
    // What a sheet hides is the engine's to say; which selectors went into one is ours.
    let texts: string[];
    beforeEach(() => {
        jest.useFakeTimers();
        texts = [];
        // The test's page has no sheets of its own to wear.
        Object.defineProperty(document, `adoptedStyleSheets`, { configurable: true, writable: true, value: [] });
        jest.spyOn(CSSStyleSheet.prototype, `insertRule`).mockImplementation((rule: string) => texts.push(rule));
        document.body.innerHTML = `<div id="top" class="banner"></div>`;
    });
    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    it(`asks once about each class and id it meets, those that come later too`, async () => {
        const asked: unknown[] = [];
        const hiding = new Hiding(given, {
            hidden: async (classes, ids) => {
                asked.push([classes, ids]);
                return { hide: classes.includes(`late`) ? [`.late`] : [], notices: [] };
            },
            stopped: async () => [],
        });
        hiding.begin();
        await settled();
        document.body.insertAdjacentHTML(`beforeend`, `<p id="top2" class="banner late"></p>`);
        await settled();
        expect(asked).toEqual([
            [[`banner`], [`top`]],
            [[`late`], [`top2`]],
        ]);
        expect(texts).toEqual([expect.stringMatching(/^@layer [a-z]{8}\{\.late\{display:none!important\}\}$/)]);
    });

    it(`knows what is gone again in a moment by the time it comes back`, async () => {
        const asked: string[] = [];
        const hidden = async (classes: readonly string[]) => {
            asked.push(...classes);
            return { hide: [], notices: [] };
        };
        new Hiding({ ...given, tells: true }, { hidden, stopped: async () => [] }).begin();
        await settled();
        document.body.insertAdjacentHTML(`beforeend`, `<div class="tried"><p class="out"></p></div>`);
        await Promise.resolve();
        document.querySelector(`.tried`)?.remove();
        await settled();
        expect(asked).toEqual([`banner`, `tried`, `out`]);
    });

    it(`takes out what a story turns out to be that comes later, piece by piece`, async () => {
        const tile = (id: string, word: string): string =>
            `<article class="card" id="${id}"><small>${word}</small><a href="/${id}">A story</a></article>`;
        document.body.innerHTML = `<main>${[`a`, `b`, `c`].map((id) => tile(id, `News`)).join(``)}</main>`;
        new Hiding({ ...given, tells: true }, { hidden: async () => undefined, stopped: async () => [] }).begin();
        await settled();
        document.querySelector(`main`)?.insertAdjacentHTML(`beforeend`, `<article class="card" id="d"></article>`);
        const story = document.querySelector(`#d`);
        story?.append(document.createElement(`small`));
        story?.firstElementChild?.append(`Sponsored`);
        story?.insertAdjacentHTML(`beforeend`, `<a href="/d">Buy</a>`);
        await settled();
        expect([`a`, `b`, `c`, `d`].map(mark)).toEqual([false, false, false, true]);
    });

    it(`closes the place of a frame it was not let have, where the engine does not say`, async () => {
        document.body.innerHTML = `<iframe id="ad" src="https://ads.test/a"></iframe><iframe id="own" src="https://site.test/b"></iframe>`;
        for (const frame of document.querySelectorAll(`iframe`)) {
            Object.defineProperties(frame, { offsetWidth: { value: 300 }, offsetHeight: { value: 100 } });
        }
        new Hiding(
            { ...given, generic: false },
            { hidden: async () => undefined, stopped: async (_, frames) => frames.filter((url) => url.includes(`ads.`)) },
        ).begin();
        await settled();
        expect([mark(`ad`), mark(`own`)]).toEqual([true, false]);
    });

    it(`keeps a notice about cookies where it can be pressed until it is over, and never takes it for an advert`, async () => {
        document.body.innerHTML = `<div class="consent"><p>We value your privacy</p></div><section id="wall"><p>Cookies</p></section>`;
        const sheets: string[] = [];
        jest.spyOn(CSSStyleSheet.prototype, `replaceSync`).mockImplementation((text: string) => void sheets.push(text));
        const rule: Rule = { selector: [css(`section`), { type: `has-text`, arg: `Cookies` }] };
        const hiding = new Hiding(
            { ...given, notices: { hide: [`.cmp`], rules: [rule] } },
            { hidden: async () => ({ hide: [], notices: [`.consent`] }), stopped: async () => [] },
        );
        hiding.begin();
        await settled();
        const waiting = sheets.at(-1) ?? ``;
        expect(waiting).toMatch(/\[data-[a-z]{8}="n"\]\{opacity:0/);
        expect(waiting).toContain(`.cmp{opacity:0`);
        expect(waiting).toContain(`.consent{opacity:0`);
        expect(
            document
                .querySelector(`#wall`)
                ?.getAttributeNames()
                .some((name) => name.startsWith(`data-`)),
        ).toBe(true);
        hiding.lift(false);
        expect(sheets.at(-1)).toContain(`.consent{display:none`);
        expect(texts).toEqual([]);
    });

    it(`takes back what a rule of words meant once the words are others`, async () => {
        document.body.innerHTML = `<section id="box"><p>Sponsored</p></section>`;
        const rule: Rule = { selector: [css(`section`), { type: `has-text`, arg: `Sponsored` }] };
        new Hiding({ ...given, rules: [rule], generic: false, tells: true }, { hidden: async () => undefined, stopped: async () => [] }).begin();
        await settled();
        expect(mark(`box`)).toBe(true);
        document.querySelector(`#box`)?.replaceChildren(document.createTextNode(`News`));
        await settled();
        expect(mark(`box`)).toBe(false);
    });
});
