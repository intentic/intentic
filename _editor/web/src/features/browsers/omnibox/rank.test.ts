import type { BrowsingEntry, BrowsingTerm } from "@intentic/sandbox-contract/schemas/browsing";
import { pageMarks } from "../bookmarks/bookmarkTree";
import { inlineCompletion, markHistory, type OmniboxQuery, type OmniboxRow, prepareHistory, rankOmnibox, segmentsOf } from "./rank";

const NOW = 1_790_000_000_000;

const page = (url: string, frecency: number, extra: Partial<BrowsingEntry> = {}): BrowsingEntry => ({
    url,
    visits: 1,
    typed: 0,
    last: NOW,
    frecency,
    ...extra,
});

const HISTORY = prepareHistory([
    page(`http://192.168.0.168/`, 600, { title: `FRITZ!Box`, typed: 3 }),
    page(`http://192.168.0.168/net/home.lua`, 80, { title: `Home network` }),
    page(`https://github.com/`, 900, { title: `GitHub` }),
    page(`https://github.com/intentic/intentic/pulls`, 500, { title: `Pull requests · intentic/intentic` }),
    page(`https://gist.github.com/radar/abc`, 50, { title: `A gist` }),
    page(`https://www.google.com/`, 700, { title: `Google` }),
    page(`https://docs.example.com/guide/install`, 40, { title: `Installing the CLI` }),
    page(`https://vuejs.org/guide/introduction.html`, 300, { title: `Introduction | Vue.js` }),
]);

const query = (text: string, more: Partial<OmniboxQuery> = {}): OmniboxQuery => ({
    text,
    history: HISTORY,
    tabs: [],
    places: [],
    terms: [],
    remote: [],
    engine: `brave`,
    complete: true,
    ...more,
});

const kinds = (rows: readonly OmniboxRow[]): string[] =>
    rows.map((row) =>
        `${row.kind} ${`url` in row ? row.url : `tab` in row ? row.tab.url : `place` in row ? row.place.name : `command` in row ? row.command.id : row.kind === `sum` ? row.sum : ``}`.trim(),
    );

describe("inline completion", () => {
    test("a host's first digits complete to the host visited, the rest selected", () => {
        expect(inlineCompletion(`192`, HISTORY)).toEqual({ text: `192.168.0.168`, url: `http://192.168.0.168/` });
        expect(inlineCompletion(`192.168.0.1`, HISTORY)).toEqual({ text: `192.168.0.168`, url: `http://192.168.0.168/` });
    });

    test("the typed part stays as typed, and the site most worth it wins", () => {
        expect(inlineCompletion(`GI`, HISTORY)).toEqual({ text: `GIthub.com`, url: `https://github.com/` });
        // `www.` typed keeps it; left out, the site completes without it.
        expect(inlineCompletion(`goo`, HISTORY)).toEqual({ text: `google.com`, url: `https://www.google.com/` });
        expect(inlineCompletion(`www.g`, HISTORY)).toEqual({ text: `www.google.com`, url: `https://www.google.com/` });
    });

    test("once a path is typed, the best page under it", () => {
        expect(inlineCompletion(`github.com/in`, HISTORY)).toEqual({
            text: `github.com/intentic/intentic/pulls`,
            url: `https://github.com/intentic/intentic/pulls`,
        });
    });

    test("a site visited once, deep, completes to that page; never visited at its root but often, to the site", () => {
        expect(inlineCompletion(`docs`, HISTORY)).toEqual({ text: `docs.example.com/guide/install`, url: `https://docs.example.com/guide/install` });
        const twice = prepareHistory([page(`https://shop.example/a`, 10), page(`https://shop.example/b`, 20)]);
        expect(inlineCompletion(`sho`, twice)).toEqual({ text: `shop.example`, url: `https://shop.example/` });
    });

    test("nothing to complete: a space, a scheme, no page, or the whole address already typed", () => {
        expect(inlineCompletion(`192 168`, HISTORY)).toBeUndefined();
        expect(inlineCompletion(`https://gi`, HISTORY)).toBeUndefined();
        expect(inlineCompletion(`zzz`, HISTORY)).toBeUndefined();
        expect(inlineCompletion(`github.com`, HISTORY)).toBeUndefined();
        expect(inlineCompletion(``, HISTORY)).toBeUndefined();
    });
});

describe("ranking", () => {
    test("the owner's case: 192 completes inline, and Enter goes to the router", () => {
        const result = rankOmnibox(query(`192`));
        expect(result.inline).toEqual({ text: `192.168.0.168`, url: `http://192.168.0.168/` });
        expect(kinds(result.rows)).toEqual([
            `history http://192.168.0.168/`,
            `history http://192.168.0.168/net/home.lua`,
            `search https://search.brave.com/search?q=192`,
        ]);
        expect(result.rows[0]?.fill).toBe(`192.168.0.168`);
    });

    test("right after a deletion nothing completes, and the default is what was typed", () => {
        const result = rankOmnibox(query(`192`, { complete: false }));
        expect(result.inline).toBeUndefined();
        expect(kinds(result.rows)[0]).toBe(`search https://search.brave.com/search?q=192`);
    });

    test("a word matches a page by its address parts and its title, best match first", () => {
        const result = rankOmnibox(query(`pull`, { complete: false }));
        expect(kinds(result.rows)).toEqual([`search https://search.brave.com/search?q=pull`, `history https://github.com/intentic/intentic/pulls`]);
        const row = result.rows[1];
        expect(row?.kind === `history` ? row.title : []).toEqual([
            { text: `Pull`, match: true },
            { text: ` requests · intentic/intentic`, match: false },
        ]);
    });

    test("an address typed whole that history knows is that page, not a second row beside it", () => {
        const result = rankOmnibox(query(`github.com`));
        expect(kinds(result.rows)).toEqual([
            `history https://github.com/`,
            `history https://github.com/intentic/intentic/pulls`,
            `history https://gist.github.com/radar/abc`,
            `search https://search.brave.com/search?q=github.com`,
        ]);
        expect(result.rows[0]?.fill).toBe(`github.com`);
    });

    test("a sandbox is found by the start of any word of its name, and is what Enter does once named in full", () => {
        const places = [`intentic`, `GitHub mirror`, `Tax office`].map((name) => ({ id: name, name }));
        const rows = (text: string, more: Partial<OmniboxQuery> = {}): string[] => kinds(rankOmnibox(query(text, { places, ...more })).rows);
        expect(rows(`tax`)).toEqual([`search https://search.brave.com/search?q=tax`, `place Tax office`]);
        expect(rows(`office t`)[1]).toBe(`place Tax office`);
        expect(rows(`fice`)).toEqual([`search https://search.brave.com/search?q=fice`]);
        expect(rows(`tax office`)).toEqual([`place Tax office`, `search https://search.brave.com/search?q=tax%20office`]);
        // An address being completed is still where Enter goes.
        expect(rows(`git`).slice(0, 2)).toEqual([`history https://github.com/`, `place GitHub mirror`]);
        const [first] = rankOmnibox(query(`INTENTIC`, { places })).rows;
        expect(first).toEqual({
            kind: `place`,
            id: `p:intentic`,
            fill: `intentic`,
            place: { id: `intentic`, name: `intentic` },
            name: [{ text: `intentic`, match: true }],
        });
    });

    test("where things are opened by name, one named comes before a search for it, and more of them are offered", () => {
        const places = [`Old code`, ...Array.from({ length: 8 }, (_, nth) => `Code ${nth}`)].map((name) => ({ id: name, name }));
        const rows = (text: string, more: Partial<OmniboxQuery>): string[] => kinds(rankOmnibox(query(text, { places, ...more })).rows);
        const opening = rows(`code`, { opening: true });
        expect(opening.slice(0, 2)).toEqual([`place Code 0`, `place Old code`]);
        expect(opening.filter((row) => row.startsWith(`place`))).toHaveLength(6);
        expect(rows(`old`, { opening: true })[0]).toBe(`place Old code`);
        expect(rows(`code`, {})[0]).toBe(`search https://search.brave.com/search?q=code`);
    });

    test("one of very many is listed by its name and never gone to by itself, however exactly it is named", () => {
        const places = [
            { id: `notes`, name: `notes`, note: `work`, aside: true as const },
            { id: `pinned`, name: `Notes 2026` },
        ];
        const rows = (text: string, more: Partial<OmniboxQuery> = {}): string[] =>
            kinds(rankOmnibox(query(text, { places, opening: true, ...more })).rows);
        expect(rows(`notes`)[0]).toBe(`place Notes 2026`);
        expect(rows(`notes`)).toContain(`place notes`);
        const alone = rows(`notes`, { places: places.slice(0, 1) });
        expect(alone.slice(0, 2)).toEqual([`search https://search.brave.com/search?q=notes`, `place notes`]);
    });

    test("an open tab is offered to switch to, in place of its page in history", () => {
        const tabs = [{ session: `browser-own`, pageId: `p2`, url: `https://vuejs.org/guide/introduction.html`, title: `Introduction | Vue.js` }];
        const result = rankOmnibox(query(`vue`, { tabs, complete: false }));
        expect(kinds(result.rows)).toEqual([`search https://search.brave.com/search?q=vue`, `tab https://vuejs.org/guide/introduction.html`]);
    });

    test("an address typed whole that a tab already shows is its address and the tab, never one title twice", () => {
        const open = { url: `https://github.com/`, title: `GitHub` };
        const tabs = [
            { session: `browser-own`, pageId: `p2`, ...open },
            { session: `browser-own`, pageId: `p3`, ...open },
        ];
        const { rows } = rankOmnibox(query(`github.com`, { tabs }));
        expect(kinds(rows).filter((row) => row.endsWith(`https://github.com/`))).toEqual([`address https://github.com/`, `tab https://github.com/`]);
    });

    test("in one's own browser an address that is open is gone back to, and opened again by the row under it", () => {
        const tabs = [
            { session: ``, pageId: `7`, url: `https://github.com`, title: `GitHub` },
            { session: ``, pageId: `8`, url: `https://github.com/`, title: `GitHub` },
            { session: ``, pageId: `9`, url: `https://gist.github.com/radar/abc`, title: `A gist` },
        ];
        const { rows, inline } = rankOmnibox(query(`gi`, { tabs, returning: true }));
        expect(kinds(rows).slice(0, 3)).toEqual([
            `tab https://github.com`,
            `address https://github.com/`,
            `history https://github.com/intentic/intentic/pulls`,
        ]);
        expect(kinds(rows).filter((row) => row.startsWith(`tab`))).toEqual([`tab https://github.com`, `tab https://gist.github.com/radar/abc`]);
        // What the field completes to is the same page.
        expect([inline?.text, rows[0]?.fill]).toEqual([`github.com`, `github.com`]);
        // Another page of the site is another page.
        expect(kinds(rankOmnibox(query(`github.com/intentic`, { tabs, returning: true, complete: false })).rows)[0]).toBe(
            `address https://github.com/intentic`,
        );
        // A search is never a tab, whatever is open.
        expect(kinds(rankOmnibox(query(`gist`, { tabs, returning: true, complete: false })).rows)[0]).toBe(
            `search https://search.brave.com/search?q=gist`,
        );
    });

    test("a sum is what Enter does where it can be nothing else, and is under the search where it can", () => {
        const rows = (text: string, more: Partial<OmniboxQuery> = {}): string[] => kinds(rankOmnibox(query(text, more)).rows);
        expect(rows(`1200 * 3`)).toEqual([`sum 3,600`, `search https://search.brave.com/search?q=1200%20*%203`]);
        expect(rankOmnibox(query(`1200 * 3`)).rows[0]?.fill).toBe(`3600`);
        expect(rows(`1200 * 3`, { locale: `de` })[0]).toBe(`sum 3.600`);
        expect(rows(`24/7`)).toEqual([`search https://search.brave.com/search?q=24%2F7`, `sum 3.42857142857`]);
        // An address stays one.
        expect(rows(`10.5/2`).slice(0, 2)).toEqual([`address https://10.5/2`, `sum 5.25`]);
    });

    test("what the browser does is found by name, accents aside, and never taken by Enter alone", () => {
        const commands = [
            { id: `find`, name: `Znajdź na stronie`, icon: `search` },
            { id: `passwords`, name: `Hasła`, icon: `key` },
            { id: `history`, name: `Historia`, icon: `history` },
        ] as const;
        const rows = (text: string): string[] => kinds(rankOmnibox(query(text, { commands, complete: false, opening: true })).rows);
        expect(rows(`hasla`)).toEqual([`search https://search.brave.com/search?q=hasla`, `command passwords`]);
        expect(rows(`stron zna`)[1]).toBe(`command find`);
        expect(rows(`h`)).not.toContain(`command history`);
        expect(rows(`history of rome`)).toEqual([`search https://search.brave.com/search?q=history%20of%20rome`]);
    });

    test("past searches, then the engine's suggestions, none repeated", () => {
        const terms: BrowsingTerm[] = [
            { term: `router login`, count: 2, last: NOW },
            { term: `vue router`, count: 1, last: NOW },
        ];
        const result = rankOmnibox(query(`router`, { terms, remote: [`router`, `router login`, `router table`], engine: `google`, complete: false }));
        expect(kinds(result.rows)).toEqual([
            `search https://www.google.com/search?q=router`,
            `suggestion https://www.google.com/search?q=router%20login`,
            `suggestion https://www.google.com/search?q=router%20table`,
        ]);
        expect(result.rows.map((row) => (row.kind === `suggestion` ? row.past : undefined))).toEqual([undefined, true, false]);
    });

    test("with nothing typed, the pages most worth going back to", () => {
        expect(kinds(rankOmnibox(query(``)).rows)).toEqual([
            `history https://github.com/`,
            `history https://www.google.com/`,
            `history http://192.168.0.168/`,
            `history https://github.com/intentic/intentic/pulls`,
            `history https://vuejs.org/guide/introduction.html`,
            `history http://192.168.0.168/net/home.lua`,
        ]);
    });

    test("a search's history is only what matched it well", () => {
        // `stal` is inside "install", mid-word: fine for an address being typed, noise under a search.
        expect(kinds(rankOmnibox(query(`stal`, { complete: false })).rows)).toEqual([`search https://search.brave.com/search?q=stal`]);
    });
});

describe("bookmarks", () => {
    const ICON = `data:image/png;base64,QUFB`;
    const marks = pageMarks(
        [
            { id: `bar`, kind: `folder`, title: `Bookmarks bar`, added: NOW },
            { id: `b1`, kind: `url`, title: `Stripe dashboard`, url: `https://dashboard.stripe.com/`, parent: `bar`, added: NOW, favicon: ICON },
            { id: `b2`, kind: `url`, title: `Vue guide`, url: `https://vuejs.org/guide/introduction.html`, parent: `bar`, added: NOW },
        ],
        [{ id: `p1`, url: `https://github.com/intentic`, active: true, favicon: `data:image/png;base64,R0g=` }],
    );
    const marked = markHistory(HISTORY, marks);

    test("a bookmark never visited is found, under its own name and icon, and completes inline", () => {
        const result = rankOmnibox(query(`dash`, { history: marked }));
        expect(result.inline).toEqual({ text: `dashboard.stripe.com`, url: `https://dashboard.stripe.com/` });
        expect(result.rows[0]).toMatchObject({
            kind: `history`,
            url: `https://dashboard.stripe.com/`,
            bookmarked: true,
            favicon: ICON,
            fill: `dashboard.stripe.com`,
        });
    });

    test("a bookmarked page ranks above plain history at an equal match", () => {
        // Both match "guide" in their address, at the start of a part of it; the plain page is visited far more.
        const equal = prepareHistory([
            page(`https://docs.example.com/guide/a`, 20_000, { title: `A` }),
            page(`https://vuejs.org/guide/introduction.html`, 3, { title: `B` }),
        ]);
        const rows = rankOmnibox(query(`guide`, { history: markHistory(equal, marks), complete: false })).rows;
        expect(kinds(rows)).toEqual([
            `search https://search.brave.com/search?q=guide`,
            `history https://vuejs.org/guide/introduction.html`,
            `history https://docs.example.com/guide/a`,
        ]);
        // Unmarked, the order is the history's own.
        expect(kinds(rankOmnibox(query(`guide`, { history: equal, complete: false })).rows)[1]).toBe(`history https://docs.example.com/guide/a`);
    });
});

describe("shown text", () => {
    test("matches are marked, case aside", () => {
        expect(segmentsOf(`GitHub`, [`git`])).toEqual([
            { text: `Git`, match: true },
            { text: `Hub`, match: false },
        ]);
        expect(segmentsOf(`abc`, [])).toEqual([{ text: `abc`, match: false }]);
    });
});
