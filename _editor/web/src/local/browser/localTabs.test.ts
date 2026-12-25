import type { LocalBrowserState, LocalBrowserTab } from "../../app/environments/localHost";
import { addressShown, fileIconOf, frequentSites, nativeTabOf, pageOf, placeOnStrip, pressedOf, sandboxPressed, stripTabOf } from "./localTabs";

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
const WORDS = { newTab: `New tab`, intentic: `Intentic`, runsHere: `Runs on this computer`, streamed: `Streamed from the sandbox` };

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

    it(`turns a page worth reading into a document and back with F9, and no other`, () => {
        const pressed = (more: Partial<LocalBrowserTab>) => pressedOf(press(`F9`), state(1, tab(1, more)));
        expect(pressed({ readable: true })).toEqual({ act: { do: `read`, id: 1, on: true } });
        expect(pressed({ readable: true, reading: { at: 2.5, here: true } })).toEqual({ act: { do: `read`, id: 1, on: false } });
        expect(pressed({})).toBeUndefined();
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

it(`answers every one of them over a sandbox too: here the keyboard is in the browser's own bar, not in the sandbox`, () => {
    const inSandbox = state(2, tab(1), tab(2, { drawn: `editor`, sandbox: `shop` }), tab(3));
    for (const [chord, asked] of [
        [`Ctrl+w`, { act: { do: `close`, id: 2 } }],
        [`F5`, { act: { do: `reload`, id: 2 } }],
        [`Alt+ArrowLeft`, { act: { do: `back`, id: 2 } }],
        [`F6`, { show: `address` }],
        [`Ctrl+Tab`, { act: { do: `select`, id: 3 } }],
    ] as const) {
        expect(pressedOf(press(chord), inSandbox)).toEqual(asked as never);
    }
});

it(`counts the sandboxes by the digit's key, whatever Alt makes of it on this keyboard`, () => {
    const key = (code: string, more: Partial<Record<`altKey` | `ctrlKey` | `shiftKey` | `metaKey`, boolean>> = { altKey: true }) =>
        sandboxPressed({ code, altKey: false, ctrlKey: false, shiftKey: false, metaKey: false, ...more });
    expect(key(`Digit1`)).toBe(0);
    expect(key(`Digit9`)).toBe(8);
    for (const nothing of [
        key(`Digit0`),
        key(`KeyA`),
        key(`Digit1`, {}),
        key(`Digit1`, { altKey: true, ctrlKey: true }),
        key(`Digit1`, { altKey: true, shiftKey: true }),
    ]) {
        expect(nothing).toBeUndefined();
    }
});

it(`names a tab by its title, else its site, and a new one as a new one`, () => {
    expect(stripTabOf(tab(1, { title: `Docs` }), WORDS)).toMatchObject({ id: `1`, label: `Docs`, note: `site1.example`, icon: `globe` });
    expect(stripTabOf(tab(1, { loading: true }), WORDS)).toMatchObject({ label: `site1.example`, icon: `spinner`, spin: true });
    expect(stripTabOf(tab(1, { url: `` }), WORDS)).toMatchObject({ label: `New tab`, icon: `browsers` });
    expect(stripTabOf(tab(1, { url: `` }), WORDS).note).toBeUndefined();
});

describe(`a sandbox in a tab`, () => {
    const shop = { id: `shop`, name: `Shop`, image: `data:image/png;base64,AA` };
    const open = tab(4, { url: `https://app.example/s/shop/agents`, drawn: `editor`, sandbox: `shop`, title: `Agents` });

    it(`goes by the sandbox's name and logo, whatever page of it is open, which is its second line`, () => {
        expect(stripTabOf(open, WORDS, shop)).toMatchObject({ label: `Shop`, note: `Agents`, place: { name: `Shop`, image: `data:image/png;base64,AA` } });
        expect(stripTabOf({ ...open, loading: true }, WORDS, shop)).toMatchObject({ label: `Shop`, icon: `spinner`, spin: true });
    });

    it(`is called by its page where it is of no sandbox, and Intentic before that is known`, () => {
        const signIn = tab(5, { url: `https://app.example/login`, drawn: `editor` });
        expect(stripTabOf({ ...signIn, title: `Sign in` }, WORDS)).toMatchObject({ label: `Sign in`, note: undefined, place: undefined });
        expect(stripTabOf(signIn, WORDS)).toMatchObject({ label: `Intentic` });
    });

    it(`has an address, as an app of its does`, () => {
        expect(pageOf(open, 4)).toMatchObject({ id: `4`, url: `https://app.example/s/shop/agents`, active: true });
    });

    it(`has its apps known by its logo, each saying whether it runs here or is streamed`, () => {
        const blender = tab(6, { url: `https://app.example/s/shop/app`, drawn: `app`, sandbox: `shop`, title: `Blender` });
        expect(stripTabOf(blender, WORDS, shop)).toMatchObject({
            label: `Blender`,
            note: `Shop · Streamed from the sandbox`,
            place: { name: `Shop`, image: `data:image/png;base64,AA` },
        });
        expect(stripTabOf(blender, WORDS, { ...shop, here: true })).toMatchObject({ note: `Shop · Runs on this computer` });
        // Before its page has said what it is, it is called after the sandbox; one the account no longer lists has no logo.
        expect(stripTabOf({ ...blender, title: undefined } as LocalBrowserTab, WORDS, shop)).toMatchObject({ label: `Shop` });
        expect(stripTabOf(blender, WORDS)).toMatchObject({ label: `Blender`, note: undefined, place: undefined });
    });
});

describe(`a tab in a window of its own`, () => {
    it(`is drawn as out, and lit while that window has the keyboard`, () => {
        expect(stripTabOf(tab(1), WORDS).out).toBeUndefined();
        expect(stripTabOf(tab(1, { window: { front: false } }), WORDS).out).toBe(`apart`);
        expect(stripTabOf(tab(1, { window: { front: true } }), WORDS).out).toBe(`front`);
    });

    it(`is passed over by the keys that walk the strip, and still counted by its place`, () => {
        const out = state(1, tab(1), tab(2, { window: { front: false } }), tab(3));
        expect(pressedOf(press(`Ctrl+Tab`), out)).toEqual({ act: { do: `select`, id: 3 } });
        expect(pressedOf(press(`Ctrl+Shift+Tab`), out)).toEqual({ act: { do: `select`, id: 3 } });
        expect(pressedOf(press(`Ctrl+2`), out)).toEqual({ act: { do: `select`, id: 2 } });
    });
});

it(`draws an app's own window among the tabs, as out for good`, () => {
    const doom = { window: 41, sandbox: `shop`, name: `Doom`, front: true };
    expect(nativeTabOf(doom, WORDS, { id: `shop`, name: `Shop`, image: `data:shop` })).toMatchObject({
        id: `native-41`,
        label: `Doom`,
        note: `Shop · Runs on this computer`,
        place: { name: `Shop`, image: `data:shop` },
        out: `front`,
        native: true,
        closable: true,
    });
    // Not on the person's list: it runs here all the same.
    expect(nativeTabOf({ window: 42, name: `Doom`, front: false }, WORDS)).toMatchObject({ note: `Runs on this computer`, place: undefined, out: `apart` });
});

it(`draws a tab on this computer's own files as what it is on, under its whole address`, () => {
    const scan = `file:///home/me/A%20scan.pdf`;
    expect(stripTabOf(tab(1, { url: scan, title: `A scan.pdf` }), WORDS)).toMatchObject({ label: `A scan.pdf`, note: `file:///home/me/A scan.pdf`, icon: `file-pdf` });
    expect(fileIconOf({ url: `file:///home/me/photos/`, title: `photos` })).toBe(`folder`);
    expect(fileIconOf({ url: `https://site1.example/a.pdf`, title: `a.pdf` })).toBeUndefined();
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
        expect(stripTabOf(tab(1, { pinned: true, title: `Mail` }), WORDS)).toMatchObject({
            pinned: true,
            compact: true,
            closable: false,
            label: `Mail`,
        });
        expect(stripTabOf(tab(1), WORDS)).toMatchObject({ pinned: false, compact: false, closable: true });
    });

    it(`leads the strip, so another tab's place among its own kind starts after them`, () => {
        const tabs = [tab(1, { pinned: true }), tab(2, { pinned: true }), tab(3), tab(4)];
        expect(placeOnStrip(tabs, 2, 0)).toBe(0);
        expect(placeOnStrip(tabs, 4, 0)).toBe(2);
    });
});

test.each([
    [`file:///tmp/za%C5%BC%C3%B3%C5%82%C4%87%20&%20100%25.txt`, `file:///tmp/zażółć & 100%25.txt`],
    // Bare, each of these would name another file.
    [`file:///tmp/a%2520b%23c%3Fd.txt`, `file:///tmp/a%2520b%23c%3Fd.txt`],
    [`file:///tmp/%FF.txt`, `file:///tmp/%FF.txt`],
    [`https://a.example/%C5%BC`, `https://a.example/%C5%BC`],
])(`%s is shown as %s, and is the same address read back`, (url, shown) => {
    expect(addressShown(url)).toBe(shown);
    expect(new URL(shown).href).toBe(url);
});
