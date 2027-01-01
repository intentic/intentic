import "@intentic/testing/dom";
import type { LocalBrowserState, LocalBrowserTab } from "../../app/environments/localHost";
import { stripItems } from "../../features/browsers/stripTab";
import {
    addressShown,
    desktopOf,
    fileIconOf,
    frequentSites,
    placeOnStrip,
    pressedOf,
    programIconOf,
    sandboxPressed,
    stripTabOf,
    tabsOnStrip,
} from "./localTabs";

const tab = (id: number, more: Partial<LocalBrowserTab> = {}): LocalBrowserTab => ({
    id,
    url: `https://site${id}.example/`,
    loading: false,
    back: false,
    forward: false,
    ...more,
});
const state = (active: number | null, ...tabs: LocalBrowserTab[]): LocalBrowserState => ({ tabs, active, laid: [], closed: [] });

// A chord as the page hears it, in the words a person says it.
const press = (chord: string) => {
    const parts = chord.split(`+`);
    const held = (name: string): boolean => parts.includes(name);
    return { key: parts.at(-1) ?? ``, ctrlKey: held(`Ctrl`), metaKey: held(`Meta`), shiftKey: held(`Shift`), altKey: held(`Alt`) };
};

const THREE = state(2, tab(1), tab(2), tab(3));

it.each<[string, LocalBrowserState, ReturnType<typeof pressedOf>]>([
    // What there is to open is listed over what is there.
    [`Ctrl+t`, THREE, { show: `newTab` }],
    [`Ctrl+w`, THREE, { act: { do: `close`, id: 2 } }],
    [`Ctrl+w`, state(null), undefined],
    [`Ctrl+Shift+T`, THREE, { act: { do: `reopen` } }],
    [`Ctrl+Tab`, THREE, { act: { do: `select`, id: 3 } }],
    [`Ctrl+Tab`, { ...THREE, active: 3 }, { act: { do: `select`, id: 1 } }],
    [`Ctrl+Shift+Tab`, THREE, { act: { do: `select`, id: 1 } }],
    [`Ctrl+9`, THREE, { act: { do: `select`, id: 3 } }],
    [`Ctrl+8`, THREE, undefined],
    [`Alt+ArrowLeft`, THREE, { act: { do: `back`, id: 2 } }],
    [`Ctrl+Shift+N`, THREE, { show: `privateWindow` }],
    [`Ctrl+d`, THREE, { act: { do: `pin`, id: 2, pinned: true } }],
    [`Ctrl+d`, state(1, tab(1, { pinned: true })), { act: { do: `pin`, id: 1, pinned: false } }],
    // Tabs side by side are each a stop on the way along the strip.
    [`Ctrl+Tab`, state(1, tab(1, { split: 7 }), tab(2, { split: 7 }), tab(3)), { act: { do: `select`, id: 2 } }],
    // Only a page worth reading turns into a document, and back.
    [`F9`, THREE, undefined],
    [`F9`, state(1, tab(1, { readable: true })), { act: { do: `read`, id: 1, on: true } }],
    [`F9`, state(1, tab(1, { reading: { at: 2.5, here: true } })), { act: { do: `read`, id: 1, on: false } }],
    [`Ctrl+f`, THREE, { act: { do: `find`, id: 2 } }],
    [`F3`, THREE, { act: { do: `findStep`, id: 2, back: false } }],
    [`Shift+F3`, THREE, { act: { do: `findStep`, id: 2, back: true } }],
    [`Ctrl+g`, THREE, { act: { do: `findStep`, id: 2, back: false } }],
    [`Ctrl+Shift+G`, THREE, { act: { do: `findStep`, id: 2, back: true } }],
    // A sandbox has a search of its own, and a new tab, a program or a page that died have no words.
    [`Ctrl+f`, state(1, tab(1, { drawn: `editor`, sandbox: `shop` })), undefined],
    [`F3`, state(1, tab(1, { url: `` })), undefined],
    [`Ctrl+f`, state(1, tab(1, { program: `folder` })), undefined],
    [`Ctrl+f`, state(1, tab(1, { crashed: true })), undefined],
    // Typing, and the chords it does not know, are the page's.
    [`t`, THREE, undefined],
    [`Shift+T`, THREE, undefined],
    [`Ctrl+c`, THREE, undefined],
    [`Ctrl+Alt+t`, THREE, undefined],
])(`answers %s`, (chord, given, asked) => {
    expect(pressedOf(press(chord), given)).toEqual(asked);
});

it(`takes ⌘ for Ctrl on a Mac, and leaves it to the system elsewhere`, () => {
    expect(pressedOf(press(`Meta+t`), THREE)).toBeUndefined();
    const platform = jest.spyOn(navigator, `platform`, `get`).mockReturnValue(`MacIntel`);
    try {
        expect(pressedOf(press(`Meta+t`), THREE)).toEqual({ show: `newTab` });
        expect(pressedOf(press(`Ctrl+t`), THREE)).toBeUndefined();
    } finally {
        platform.mockRestore();
    }
});

it(`counts the sandboxes by the digit's key, whatever Alt makes of it on this keyboard`, () => {
    const key = (code: string, more: object = {}) => sandboxPressed({ code, altKey: true, ctrlKey: false, shiftKey: false, metaKey: false, ...more });
    expect([key(`Digit1`), key(`Digit9`)]).toEqual([0, 8]);
    expect([key(`Digit0`), key(`KeyA`), key(`Digit1`, { altKey: false }), key(`Digit1`, { ctrlKey: true })]).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
});

const WORDS = { newTab: `New tab`, intentic: `Intentic`, runsHere: `Here`, streamed: `Streamed` };
const SHOP = { id: `shop`, name: `Shop` };
const EDITOR = tab(4, { drawn: `editor`, sandbox: `shop`, title: `Agents` });
const BLENDER = tab(6, { drawn: `app`, sandbox: `shop`, title: `Blender` });

const CONTACTS = tab(10, { drawn: `app`, sandbox: `shop`, title: `Contacts`, url: `https://app.example/s/shop/floating/contacts/c-ada` });
const FILES = tab(7, { drawn: `app`, sandbox: `shop`, title: `notes`, url: `https://app.example/s/shop/floating/files/notes` });

const named = (one: LocalBrowserTab, box?: Parameters<typeof stripTabOf>[2]) => stripTabOf(one, WORDS, box, false);
it(`turns while its page is on its way, whether another loads or its site brings the next one itself`, () => {
    const turns = [{}, { loading: true }, { moving: true }].map((more) => named(tab(1, { favicon: `data:,`, ...more })));
    expect(turns.map(({ spin, icon }) => [spin, icon])).toEqual([
        [false, `globe`],
        [true, `spinner`],
        [true, `spinner`],
    ]);
});

const PROGRAM = tab(8, { url: `intentic-window:41`, program: `app`, sandbox: `shop`, title: `Doom` });
it(`is one tab on the strip from an app's page to its window, which has another id`, () => {
    const page = tab(6, { drawn: `app`, sandbox: `shop`, title: `Discord` });
    const window = tab(9, { key: 6, url: `intentic-window:41`, program: `app`, sandbox: `shop`, title: `Discord` });
    const keys = [page, window].map((one) => stripItems([named(one, SHOP)]).map(({ key }) => key));
    expect(keys).toEqual([[`6`], [`6`]]);
});

it.each([
    [`a site by its title`, named(tab(1, { title: `Docs` })), `Docs`, `site1.example`],
    [`a site with no title yet by its host`, named(tab(1)), `site1.example`, `site1.example`],
    [`a new tab as one`, named(tab(1, { url: `` })), `New tab`, undefined],
    [`a sandbox by its own name, its page second`, named(EDITOR, SHOP), `Shop`, `Agents`],
    [`a page of no sandbox before it says what it is`, named(tab(5, { drawn: `editor` })), `Intentic`, undefined],
    [`a sandbox's app by where its picture comes from`, named(BLENDER, SHOP), `Blender`, `Shop · Streamed`],
    [`one that runs here`, named(BLENDER, { ...SHOP, here: true }), `Blender`, `Shop · Here`],
    [`one of a sandbox no longer listed`, named(BLENDER), `Blender`, undefined],
    [`a sandbox's files by the folder they are at, and whose they are`, named(FILES, SHOP), `notes`, `Shop`],
    [`its contacts by their name, and whose they are`, named(CONTACTS, SHOP), `Contacts`, `Shop`],
    [`a program's window, never by its address`, named(PROGRAM, SHOP), `Doom`, `Shop · Here`],
    [`a page of the app's own`, named(tab(9, { url: `intentic-window:7`, program: `own`, page: `passwords`, title: `Hasła` })), `Hasła`, undefined],
    [
        `a file under its whole address`,
        named(tab(1, { url: `file:///home/me/A%20scan.pdf`, title: `A scan.pdf` })),
        `A scan.pdf`,
        `file:///home/me/A scan.pdf`,
    ],
])(`names %s`, (_what, strip, label, note) => {
    expect([strip.label, strip.note]).toEqual([label, note]);
});

it(`draws a sandbox's files as a folder, where its other tabs wear its logo`, () => {
    const files = named(FILES, SHOP);
    expect([files.icon, files.place, named({ ...FILES, loading: true }, SHOP).icon]).toEqual([`folder`, undefined, `spinner`]);
    expect(named(BLENDER, SHOP).place).toEqual({ name: `Shop`, image: null });
});

it(`takes a new tab by itself for the desktop on Intentic OS, which is no tab of the strip and has no number`, () => {
    const empty = tab(7, { url: `` });
    const on = (more: Partial<LocalBrowserState>, own = empty) => {
        const now = { ...state(7, tab(1), tab(2), own), ...more };
        return { desktop: desktopOf(now)?.id, strip: tabsOnStrip(now).map(({ id }) => id), last: pressedOf(press(`Ctrl+9`), now) };
    };
    expect(on({ screen: true })).toEqual({ desktop: 7, strip: [1, 2], last: { act: { do: `select`, id: 2 } } });
    // In a window, among the private tabs, and as the empty half of a split it is a tab like any other.
    for (const now of [on({}), on({ screen: true, private: true }), on({ screen: true }, { ...empty, split: 4 })]) {
        expect(now).toEqual({ desktop: undefined, strip: [1, 2, 7], last: { act: { do: `select`, id: 7 } } });
    }
    expect(on({ screen: true, active: 1 }).desktop).toBeUndefined();
});

it(`tells a folder of this computer from a file, and either from a site`, () => {
    expect(fileIconOf({ url: `file:///home/me/photos/`, title: `photos` })).toBe(`folder`);
    expect(fileIconOf({ url: `https://site1.example/a.pdf`, title: `a.pdf` })).toBeUndefined();
});

it(`draws a page of the app's own by its glyph on every rail, and one with none there as a thing of the app's`, () => {
    const icons = [`passwords`, `repair`, `terminal`, `sandbox-new`, undefined].map((page) => programIconOf({ program: `own`, page }));
    expect(icons).toEqual([`key`, `wrench`, `terminal`, `box`, `box`]);
    expect([programIconOf({ program: `folder` }), programIconOf({ program: `app`, page: `repair` }), programIconOf({})]).toEqual([
        `folder`,
        `box`,
        undefined,
    ]);
});

it(`offers each site once on a new tab, by its best page, eight at most`, () => {
    const sites = frequentSites([
        { url: `https://www.github.com/intentic`, title: `intentic` },
        { url: `https://github.com/` },
        ...Array.from({ length: 12 }, (_, at) => ({ url: `https://n${at}.example/` })),
    ]);
    expect(sites).toHaveLength(8);
    expect(sites.slice(0, 2)).toEqual([
        { host: `github.com`, url: `https://www.github.com/intentic`, title: `intentic` },
        { host: `n0.example`, url: `https://n0.example/`, title: `n0.example` },
    ]);
});

it(`draws a pinned tab as its icon alone, and says of each whether it is pinned, but of what cannot be`, () => {
    const of = (one: LocalBrowserTab) => [named(one).pin, named(one).compact];
    expect([of(tab(1, { pinned: true })), of(tab(1))]).toEqual([
        [`on`, true],
        [`off`, false],
    ]);
    // A new tab, and a program's window.
    expect([of(tab(1, { url: `` }))[0], of(tab(1, { program: `app` }))[0]]).toEqual([undefined, undefined]);
});

it(`keeps the pinned tabs ahead of every other, wherever one is dragged`, () => {
    const tabs = [tab(1, { pinned: true }), tab(2, { pinned: true }), tab(3), tab(4)];
    expect([placeOnStrip(tabs, 2, 0), placeOnStrip(tabs, 4, 0)]).toEqual([0, 2]);
});

it(`counts the tabs before the place a split is let go at, itself left out and one beside a pinned one among the pinned`, () => {
    // A pinned one, one it is beside, two side by side, and one alone.
    const tabs = [tab(1, { pinned: true, split: 5 }), tab(2, { split: 5 }), tab(3, { split: 6 }), tab(4, { split: 6 }), tab(9)];
    expect([placeOnStrip(tabs, 3, 0), placeOnStrip(tabs, 3, 1), placeOnStrip(tabs, 9, 0), placeOnStrip(tabs, 2, 0)]).toEqual([2, 3, 2, 0]);
    // Pulled out of its split, the one it leaves is among those it is let go after.
    expect([placeOnStrip(tabs, 3, 1, true), placeOnStrip(tabs, 3, 2, true), placeOnStrip(tabs, 2, 1, true)]).toEqual([3, 4, 2]);
});

it.each([
    [`file:///tmp/za%C5%BC%C3%B3%C5%82%C4%87%20&%20100%25.txt`, `file:///tmp/zażółć & 100%25.txt`],
    // Bare, each of these would name another file.
    [`file:///tmp/a%2520b%23c%3Fd.txt`, `file:///tmp/a%2520b%23c%3Fd.txt`],
    [`file:///tmp/%FF.txt`, `file:///tmp/%FF.txt`],
    [`https://a.example/%C5%BC`, `https://a.example/%C5%BC`],
])(`%s is shown as %s, and is the same address read back`, (url, shown) => {
    expect(addressShown(url)).toBe(shown);
    expect(new URL(shown).href).toBe(url);
});
