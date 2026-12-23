import type { LocalBrowserState, LocalBrowserTab } from "../../app/environments/localHost";
import { frequentSites, placeOnStrip, pressedOf, stripTabOf } from "./localTabs";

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

describe(`the keys a browser answers to`, () => {
    it.each([
        [`Ctrl+t`, { act: { do: `open` } }],
        [`Ctrl+w`, { act: { do: `close`, id: 2 } }],
        [`Ctrl+Shift+T`, { act: { do: `reopen` } }],
        [`Ctrl+Tab`, { act: { do: `select`, id: 3 } }],
        [`Ctrl+Shift+Tab`, { act: { do: `select`, id: 1 } }],
        [`Ctrl+1`, { act: { do: `select`, id: 1 } }],
        [`Ctrl+9`, { act: { do: `select`, id: 3 } }],
        [`Alt+ArrowLeft`, { act: { do: `back`, id: 2 } }],
        [`F5`, { act: { do: `reload`, id: 2 } }],
        [`Ctrl+l`, { show: `address` }],
        [`Ctrl+d`, { show: `star` }],
        [`Ctrl+n`, { show: `window` }],
        [`Ctrl+Shift+N`, { show: `privateWindow` }],
    ])(`%s`, (chord, asked) => {
        expect(pressedOf(press(chord), THREE)).toEqual(asked as never);
    });

    it(`takes ⌘ for Ctrl on a Mac, and leaves it to the system elsewhere`, () => {
        expect(pressedOf(press(`Meta+t`), THREE)).toBeUndefined();
        const held = Object.getOwnPropertyDescriptor(navigator, `platform`);
        Object.defineProperty(navigator, `platform`, { value: `MacIntel`, configurable: true });
        try {
            expect(pressedOf(press(`Meta+t`), THREE)).toEqual({ act: { do: `open` } });
            expect(pressedOf(press(`Ctrl+t`), THREE)).toBeUndefined();
        } finally {
            if (held === undefined) {
                Reflect.deleteProperty(navigator, `platform`);
            } else {
                Object.defineProperty(navigator, `platform`, held);
            }
        }
    });

    it(`goes round at the ends, and asks nothing of a tab that is not there`, () => {
        expect(pressedOf(press(`Ctrl+Tab`), state(3, tab(1), tab(2), tab(3)))).toEqual({ act: { do: `select`, id: 1 } });
        expect(pressedOf(press(`Ctrl+8`), THREE)).toBeUndefined();
        expect(pressedOf(press(`Ctrl+w`), state(null))).toBeUndefined();
    });

    it(`leaves typing, and the chords it does not know, to the page`, () => {
        for (const chord of [`t`, `Ctrl+c`, `Ctrl+Alt+t`, `Shift+T`]) {
            expect(pressedOf(press(chord), THREE)).toBeUndefined();
        }
    });
});

it(`names a tab by its title, else its site, and a new one as a new one`, () => {
    expect(stripTabOf(tab(1, { title: `Docs` }), `New tab`)).toMatchObject({ id: `1`, label: `Docs`, note: `site1.example`, icon: `globe` });
    expect(stripTabOf(tab(1, { loading: true }), `New tab`)).toMatchObject({ label: `site1.example`, icon: `spinner`, spin: true });
    expect(stripTabOf(tab(1, { url: `` }), `New tab`)).toMatchObject({ label: `New tab`, note: undefined });
});

it(`offers each site once on a new tab, by its best page, eight at most`, () => {
    const visited = [
        { url: `https://www.github.com/intentic`, title: `intentic` },
        { url: `https://github.com/` },
        ...Array.from({ length: 12 }, (_, at) => ({ url: `https://n${at}.example/` })),
    ];
    const sites = frequentSites(visited);
    expect(sites).toHaveLength(8);
    expect(sites[0]).toEqual({ host: `github.com`, url: `https://www.github.com/intentic`, title: `intentic` });
    expect(sites[1]).toEqual({ host: `n0.example`, url: `https://n0.example/`, title: `n0.example` });
});

describe(`a pinned tab`, () => {
    it(`is its icon alone, held where a stray press does not close it`, () => {
        expect(stripTabOf(tab(1, { pinned: true, title: `Mail` }), `New tab`)).toMatchObject({
            pinned: true,
            compact: true,
            closable: false,
            label: `Mail`,
        });
        expect(stripTabOf(tab(1), `New tab`)).toMatchObject({ pinned: false, compact: false, closable: true });
    });

    it(`leads the strip, so another tab's place among its own kind starts after them`, () => {
        const tabs = [tab(1, { pinned: true }), tab(2, { pinned: true }), tab(3), tab(4)];
        expect(placeOnStrip(tabs, 2, 0)).toBe(0);
        expect(placeOnStrip(tabs, 4, 0)).toBe(2);
    });
});
