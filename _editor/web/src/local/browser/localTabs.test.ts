import "@intentic/testing/dom";
import type { LocalBrowserState, LocalBrowserTab } from "../../app/environments/localHost";
import { addressShown, fileIconOf, frequentSites, nativeTabOf, placeOnStrip, pressedOf, sandboxPressed, stripTabOf } from "./localTabs";

const tab = (id: number, more: Partial<LocalBrowserTab> = {}): LocalBrowserTab => ({
    id,
    url: `https://site${id}.example/`,
    loading: false,
    back: false,
    forward: false,
    ...more,
});
const state = (active: number | null, ...tabs: LocalBrowserTab[]): LocalBrowserState => ({ tabs, active, closed: [] });

// A chord as the page hears it, in the words a person says it.
const press = (chord: string) => {
    const parts = chord.split(`+`);
    const held = (name: string): boolean => parts.includes(name);
    return { key: parts.at(-1) ?? ``, ctrlKey: held(`Ctrl`), metaKey: held(`Meta`), shiftKey: held(`Shift`), altKey: held(`Alt`) };
};

const THREE = state(2, tab(1), tab(2), tab(3));
const APART = { window: { front: false } };

it.each<[string, LocalBrowserState, ReturnType<typeof pressedOf>]>([
    [`Ctrl+t`, THREE, { act: { do: `open` } }],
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
    // A tab in a window of its own is no stop on the way along the strip, and still counted by its place.
    [`Ctrl+Tab`, state(1, tab(1), tab(2, APART), tab(3)), { act: { do: `select`, id: 3 } }],
    [`Ctrl+2`, state(1, tab(1), tab(2, APART), tab(3)), { act: { do: `select`, id: 2 } }],
    // Only a page worth reading turns into a document, and back.
    [`F9`, THREE, undefined],
    [`F9`, state(1, tab(1, { readable: true })), { act: { do: `read`, id: 1, on: true } }],
    [`F9`, state(1, tab(1, { reading: { at: 2.5, here: true } })), { act: { do: `read`, id: 1, on: false } }],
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
        expect(pressedOf(press(`Meta+t`), THREE)).toEqual({ act: { do: `open` } });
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

it.each([
    [`a site by its title`, stripTabOf(tab(1, { title: `Docs` }), WORDS), `Docs`, `site1.example`],
    [`a site with no title yet by its host`, stripTabOf(tab(1), WORDS), `site1.example`, `site1.example`],
    [`a new tab as one`, stripTabOf(tab(1, { url: `` }), WORDS), `New tab`, undefined],
    [`a sandbox by its own name, its page second`, stripTabOf(EDITOR, WORDS, SHOP), `Shop`, `Agents`],
    [`a page of no sandbox before it says what it is`, stripTabOf(tab(5, { drawn: `editor` }), WORDS), `Intentic`, undefined],
    [`a sandbox's app by where its picture comes from`, stripTabOf(BLENDER, WORDS, SHOP), `Blender`, `Shop · Streamed`],
    [`one that runs here`, stripTabOf(BLENDER, WORDS, { ...SHOP, here: true }), `Blender`, `Shop · Here`],
    [`one of a sandbox no longer listed`, stripTabOf(BLENDER, WORDS), `Blender`, undefined],
    [`an app's own window`, nativeTabOf({ window: 41, name: `Doom`, front: true }, WORDS, SHOP), `Doom`, `Shop · Here`],
    [
        `a file under its whole address`,
        stripTabOf(tab(1, { url: `file:///home/me/A%20scan.pdf`, title: `A scan.pdf` }), WORDS),
        `A scan.pdf`,
        `file:///home/me/A scan.pdf`,
    ],
])(`names %s`, (_what, strip, label, note) => {
    expect([strip.label, strip.note]).toEqual([label, note]);
});

it(`tells a folder of this computer from a file, and either from a site`, () => {
    expect(fileIconOf({ url: `file:///home/me/photos/`, title: `photos` })).toBe(`folder`);
    expect(fileIconOf({ url: `https://site1.example/a.pdf`, title: `a.pdf` })).toBeUndefined();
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

it(`holds a pinned tab where a stray press does not close it, ahead of every other`, () => {
    expect([stripTabOf(tab(1, { pinned: true }), WORDS).closable, stripTabOf(tab(1), WORDS).closable]).toEqual([false, true]);
    const tabs = [tab(1, { pinned: true }), tab(2, { pinned: true }), tab(3), tab(4)];
    expect([placeOnStrip(tabs, 2, 0), placeOnStrip(tabs, 4, 0)]).toEqual([0, 2]);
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
