// Each scriptlet as a page gets it: its text and its helpers' texts, called with texts, in the page's own world.
import "@intentic/testing/dom";
import { resources } from "./bundle.js";

const all = new Map(resources().flatMap((one) => [one.name, ...one.aliases].map((name) => [name, one] as const)));
const textOf = (name: string): string =>
    new TextDecoder().decode(Uint8Array.from(atob(all.get(name)?.content ?? ``), (char) => char.codePointAt(0) ?? 0));

/** The script of `name(…given)` as the app has a page run it. */
const script = (name: string, ...given: string[]): string => {
    const one = all.get(`${name}.js`);
    const text = textOf(`${name}.js`);
    const called = /^function\s+(\w+)/.exec(text)?.[1] ?? `none`;
    const helpers = (one?.dependencies ?? []).map(textOf);
    return `${[...helpers, text].join(`\n`)}\n${called}(${given.map((word) => JSON.stringify(word)).join(`, `)});`;
};
const run = (name: string, ...given: string[]): void => new Function(script(name, ...given))();
// SAFETY: a page's own window, which holds whatever its scripts put there.
const page = globalThis as unknown as Record<string, any>;

describe(`what a list may name`, () => {
    it(`has each name once`, () => {
        const names = resources().flatMap(({ name, aliases }) => [name, ...aliases]);
        expect(names.filter((name, at) => names.indexOf(name) !== at)).toEqual([]);
    });

    it(`stands by itself: every text runs with nothing but the helpers named beside it`, () => {
        const known = new Set(resources().map(({ name }) => name));
        for (const { name, kind, dependencies } of resources().filter((one) => one.kind.mime.endsWith(`javascript`))) {
            const used = new Set(textOf(name).match(/\bintentic[A-Z]\w*/g));
            used.delete(name);
            const given = new Set(dependencies);
            // A helper may use another, which is then named by whoever is given the first.
            expect({ name, missing: [...used].filter((one) => known.has(one) && !given.has(one) && kind.mime !== `fn/javascript`) }).toEqual({
                name,
                missing: [],
            });
            for (const helper of dependencies ?? []) {
                const inside = [...new Set(textOf(helper).match(/\bintentic[A-Z]\w*/g))].filter((one) => one !== helper && known.has(one));
                expect({ name, helper, missing: inside.filter((one) => !given.has(one)) }).toEqual({ name, helper, missing: [] });
            }
        }
    });
});

describe(`a value the page looks for`, () => {
    it(`is what the list says, now or once its owner is made`, () => {
        page[`shop`] = { hasAds: true, name: `x` };
        run(`set-constant`, `shop.hasAds`, `false`);
        run(`set`, `later.config.ads`, `0`);
        page[`later`] = { config: { ads: 5 } };
        page[`shop`].hasAds = true;
        expect(page[`shop`].hasAds).toBe(false);
        expect(page[`later`].config.ads).toBe(0);
    });

    it(`is never a text of the list's own, nor of another kind than the page's`, () => {
        page[`own`] = { word: `a`, list: [1] };
        run(`set-constant`, `own.word`, `alert(1)`);
        run(`set-constant`, `own.list`, `true`);
        expect(page[`own`]).toEqual({ word: `a`, list: [1] });
    });

    it(`stops the script that reads it, or writes it`, () => {
        page[`detector`] = {};
        run(`aopr`, `detector`);
        run(`aopw`, `tracker.start`);
        page[`tracker`] = {};
        expect(() => page[`detector`]).toThrow(ReferenceError);
        expect(() => (page[`tracker`].start = 1)).toThrow(ReferenceError);
    });
});

describe(`a page's timers, listeners and windows`, () => {
    it(`are left out where their code is the one meant`, async () => {
        const heard: string[] = [];
        run(`nostif`, `showWall`, `10`);
        const showWall = (): void => void heard.push(`wall`);
        const other = (): void => void heard.push(`other`);
        setTimeout(() => showWall(), 10);
        setTimeout(other, 10);
        run(`aeld`, `click`, `popup`);
        const target = new EventTarget();
        target.addEventListener(`click`, () => heard.push(`popup`));
        target.addEventListener(`click`, () => heard.push(`kept`));
        target.dispatchEvent(new Event(`click`));
        // After both: timers of one length run in the order they were set.
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(heard).toEqual([`kept`, `other`]);
    });

    it(`open no window that matches`, () => {
        const opened: unknown[] = [];
        page[`open`] = (url: string) => opened.push(url);
        run(`nowoif`, `ads.test`);
        page[`open`](`https://ads.test/`);
        page[`open`](`https://site.test/`);
        expect(opened).toEqual([`https://site.test/`]);
    });
});

describe(`an answer full of adverts`, () => {
    it(`is read without them`, () => {
        run(`json-prune`, `ads list.[-].isAd items.[].promo`);
        const text = JSON.stringify({ ads: [1], list: [{ isAd: true }, { id: 2 }], items: [{ promo: 1, id: 1 }, { id: 2 }] });
        expect(JSON.parse(text)).toEqual({ list: [{ id: 2 }], items: [{ id: 1 }, { id: 2 }] });
    });

    it(`is left whole where what the list asks for is not in it`, () => {
        run(`json-prune`, `spots`, `player.id`);
        expect(JSON.parse(`{"spots":[1]}`)).toEqual({ spots: [1] });
        expect(JSON.parse(`{"spots":[1],"player":{"id":3}}`)).toEqual({ player: { id: 3 } });
    });

    it(`prunes the player's actual response even when a JSON.parse rule removes the same fields`, async () => {
        const fields = `adSlots playerResponse.adSlots [].playerResponse.adSlots`;
        const args = [fields, ``, `propsToMatch`, `/player`];
        const rules = [script(`json-prune`, fields), script(`json-prune-fetch-response`, ...args), script(`json-prune-xhr-response`, ...args)];
        const raw = `{"adSlots":[1],"videoDetails":{"title":"kept"}}`;
        const clean = `{"videoDetails":{"title":"kept"}}`;
        let body = raw;
        class Xhr {
            readyState = 4;
            responseType = `text`;
            open(_method: string, _url: string): void {}
            get responseText(): string {
                return body;
            }
            get response(): string | object {
                return this.responseType === `json` ? JSON.parse(body) : body;
            }
        }
        class Answer extends Response {}
        const site = { fetch: async (_url: string) => new Answer(body, { status: 201 }) };
        const parser = { parse: JSON.parse, stringify: JSON.stringify };
        new Function(`window`, `JSON`, `Response`, `XMLHttpRequest`, rules.join(`\n`))(site, parser, Answer, Xhr);
        const url = `/youtubei/v1/player?prettyPrint=false`;
        const xhr = new Xhr();
        xhr.open(`POST`, url);
        expect(parser.parse(raw)).toEqual(JSON.parse(clean));
        expect(xhr.responseText).toBe(clean);
        expect(xhr.response).toBe(clean);
        xhr.responseType = `json`;
        expect(xhr.response).toEqual(JSON.parse(clean));
        const answer = await site.fetch(url);
        expect(answer.status).toBe(201);
        expect(await answer.text()).toBe(clean);
        expect(await (await site.fetch(`/browse`)).text()).toBe(raw);
        xhr.open(`GET`, `/browse`);
        expect(xhr.responseText).toBe(raw);
        body = `)]}'\n[{"playerResponse":${raw}}]`;
        expect(await (await site.fetch(url)).text()).toBe(`)]}'\n[{"playerResponse":${clean}}]`);
        for (body of [`not JSON`, `{ "keep" : 42 }`]) {
            expect(await (await site.fetch(url)).text()).toBe(body);
        }
    });

    it(`is not fetched at all where its address is meant`, async () => {
        const asked: string[] = [];
        page[`fetch`] = async (url: string) => {
            asked.push(url);
            return new Response(`real`);
        };
        run(`no-fetch-if`, `/pagead/`);
        expect(await (await page[`fetch`](`https://x.test/pagead/a.js`)).text()).toBe(``);
        expect(await (await page[`fetch`](`https://x.test/data`)).text()).toBe(`real`);
        expect(asked).toEqual([`https://x.test/data`]);
    });
});

describe(`a notice answered`, () => {
    it(`keeps the words such answers are made of, and no others`, () => {
        run(`set-local-storage-item`, `consent`, `accepted`);
        run(`set-local-storage-item`, `stolen`, `<script>`);
        expect(localStorage.getItem(`consent`)).toBe(`accepted`);
        expect(localStorage.getItem(`stolen`)).toBe(null);
        run(`set-local-storage-item`, `consent`, `$remove$`);
        expect(localStorage.getItem(`consent`)).toBe(null);
    });

    it(`keeps an empty one by its name, and drops all a pattern means`, () => {
        for (const [key, value] of [
            [`seen_a`, `emptyArr`],
            [`seen_b`, `emptyObj`],
            [`seen_c`, `emptyStr`],
            [`seen_d`, `null`],
        ] as const) {
            run(`set-local-storage-item`, key, value);
        }
        expect([`seen_a`, `seen_b`, `seen_c`, `seen_d`].map((key) => localStorage.getItem(key))).toEqual([`[]`, `{}`, ``, `null`]);
        run(`set-local-storage-item`, `/^seen_[ab]$/`, `$remove$`);
        run(`set-local-storage-item`, `seen`, `$remove$`);
        expect(Object.keys(localStorage).toSorted()).toEqual([`seen_c`, `seen_d`]);
        localStorage.clear();
    });
});

describe(`what is written in the page`, () => {
    beforeEach(() => (document.body.innerHTML = ``));
    const linked = (html: string, ...given: string[]): string | null => {
        document.body.innerHTML = html;
        run(`href-sanitizer`, `a`, ...given);
        return document.querySelector(`a`)?.getAttribute(`href`) ?? null;
    };
    const far = `https://count.test/go?to=${encodeURIComponent(`https://shop.test/x`)}`;

    it(`has a link go where it says, by its words, a part of its address, or an attribute`, () => {
        expect(linked(`<a href="${far}">https://shop.test/a …</a>`)).toBe(`https://shop.test/a`);
        expect(linked(`<a href="${far}">Shop</a>`, `?to`)).toBe(`https://shop.test/x`);
        expect(linked(`<a href="${far}" data-to="//shop.test/b">Shop</a>`, `[data-to]`)).toBe(`${location.protocol}//shop.test/b`);
        expect(linked(`<a href="https://count.test/go?to=${btoa(`https://shop.test/c`)}">Shop</a>`, `?to -base64`)).toBe(`https://shop.test/c`);
    });

    it(`leaves a link that is not what the list took it for`, () => {
        expect(linked(`<a href="${far}">Shop</a>`)).toBe(far);
        expect(linked(`<a href="${far}" data-to="%">Shop</a>`, `[data-to] -base64 ?to`)).toBe(far);
        expect(linked(`<a href="${far}">Shop</a>`, `[data-none]`)).toBe(far);
    });
});

describe(`a library that is not there`, () => {
    const load = (name: string): void => void new Function(textOf(name))();

    it(`runs what the page queued for it`, () => {
        const ran: string[] = [];
        page[`googletag`] = { cmd: [() => ran.push(`queued`)] };
        load(`googletagservices_gpt.js`);
        page[`googletag`].cmd.push(() => ran.push(`later`));
        const slot = page[`googletag`].defineSlot(`/1/a`, [1, 1], `ad`).setTargeting(`k`, `v`).addService(page[`googletag`].pubads());
        expect(slot.getSlotElementId()).toBe(`ad`);
        expect(ran).toEqual([`queued`, `later`]);
    });

    it(`tells a player there is no advert, so it plays`, async () => {
        load(`google-ima.js`);
        const { ima } = page[`google`];
        const loader = new ima.AdsLoader(new ima.AdDisplayContainer(document.body, undefined));
        const said = new Promise<any>((resolve) => loader.addEventListener(ima.AdErrorEvent.Type.AD_ERROR, resolve));
        const request = new ima.AdsRequest();
        request.adTagUrl = `https://ads.test/vast`;
        request.setAdWillAutoPlay(true);
        loader.requestAds(request);
        expect((await said).getError().getErrorCode()).toBe(1009);
    });
});
