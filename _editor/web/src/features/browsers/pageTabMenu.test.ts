import type { BrowserClosedTab, BrowserPage } from "@intentic/sandbox-contract/schemas/terminal";
import type { MenuItem } from "primevue/menuitem";
import { type TabMenuActions, tabMenu } from "./pageTabMenu";

const words = {
    reload: `Reload`,
    duplicate: `Duplicate`,
    mute: `Mute tab`,
    unmute: `Unmute tab`,
    copyAddress: `Copy address`,
    openInYours: `Open in your browser`,
    close: `Close tab`,
    closeOthers: `Close other tabs`,
    closeRight: `Close tabs to the right`,
    reopen: `Reopen closed tab`,
    recentlyClosed: `Recently closed`,
    keepInDock: `Keep in Dock`,
    removeFromDock: `Remove from Dock`,
};

const page = (id: string, extra: Partial<BrowserPage> = {}): BrowserPage => ({ id, url: `https://${id}.test/`, active: false, ...extra });

const actions = (): TabMenuActions & { readonly calls: string[] } => {
    const calls: string[] = [];
    return {
        calls,
        reload: () => calls.push(`reload`),
        duplicate: () => calls.push(`duplicate`),
        mute: (muted) => calls.push(muted ? `mute` : `unmute`),
        copyAddress: () => calls.push(`copy`),
        close: () => calls.push(`close`),
        closeOthers: () => calls.push(`closeOthers`),
        closeRight: () => calls.push(`closeRight`),
        reopen: (closedId) => calls.push(`reopen:${closedId ?? `last`}`),
    };
};

// The menu as a line of its rows, a separator as `—` and a submenu's rows in brackets after its label.
const rows = (items: readonly MenuItem[]): string =>
    items
        .map((item) =>
            item.separator === true ? `—` : item.items === undefined ? String(item.label) : `${String(item.label)} [${rows(item.items)}]`,
        )
        .join(` | `);

const run = (items: readonly MenuItem[], label: string): void => {
    const row = items.flatMap((item) => [item, ...(item.items ?? [])]).find((item) => item.label === label);
    row?.command?.({ originalEvent: new Event(`click`), item: row });
};

describe(`a web page tab's own menu`, () => {
    test(`offers what a browser's does, in its order, for a tab among others`, () => {
        const pages = [page(`a`), page(`b`), page(`c`)];
        expect(rows(tabMenu({ page: pages[1] ?? page(`b`), pages, closed: [], words, act: actions() }))).toBe(
            `Reload | Duplicate | Copy address | — | Close tab | Close other tabs | Close tabs to the right`,
        );
    });

    test(`offers a page of another computer's browser in the reader's own, and a new tab nowhere`, () => {
        const act = { ...actions(), openInYours: () => act.calls.push(`yours`) };
        const menu = tabMenu({ page: page(`a`), pages: [page(`a`)], closed: [], words, act });
        expect(rows(menu)).toBe(`Reload | Duplicate | Copy address | Open in your browser | — | Close tab`);
        run(menu, `Open in your browser`);
        expect(act.calls).toEqual([`yours`]);
        const blank = page(`a`, { url: `about:blank` });
        expect(rows(tabMenu({ page: blank, pages: [blank], closed: [], words, act }))).toBe(`Reload | — | Close tab`);
    });

    test(`puts a sandbox's tab into the dock of a screen that has one, and takes it out`, () => {
        const act = actions();
        const menuFor = (held: boolean): readonly MenuItem[] =>
            tabMenu({
                page: page(`a`),
                pages: [page(`a`)],
                closed: [],
                words,
                act: { ...act, duplicate: undefined, dock: { held, turn: () => act.calls.push(`dock`) } },
            });
        expect(rows(menuFor(false))).toBe(`Reload | Keep in Dock | Copy address | — | Close tab`);
        expect(rows(menuFor(true))).toBe(`Reload | Remove from Dock | Copy address | — | Close tab`);
        run(menuFor(true), `Remove from Dock`);
        expect(act.calls).toEqual([`dock`]);
    });

    test(`offers a page of this computer's browser in each paired sandbox, and a new tab in none`, () => {
        const act = actions();
        const openInSandbox = [`Work`, `Home`].map((name) => ({ label: `Open in ${name}`, run: () => act.calls.push(name) }));
        const menu = tabMenu({ page: page(`a`), pages: [page(`a`)], closed: [], words, act: { ...act, openInSandbox } });
        expect(rows(menu)).toBe(`Reload | Duplicate | Copy address | Open in Work | Open in Home | — | Close tab`);
        run(menu, `Open in Home`);
        expect(act.calls).toEqual([`Home`]);
        const blank = page(`a`, { url: `about:blank` });
        expect(rows(tabMenu({ page: blank, pages: [blank], closed: [], words, act: { ...act, openInSandbox } }))).toBe(`Reload | — | Close tab`);
    });

    test(`leaves out what would do nothing: no others to close, none to the right, nothing to copy or duplicate`, () => {
        const lone = page(`a`, { url: `about:blank` });
        expect(rows(tabMenu({ page: lone, pages: [lone], closed: [], words, act: actions() }))).toBe(`Reload | — | Close tab`);
        const pages = [page(`a`), page(`b`)];
        expect(rows(tabMenu({ page: pages[1] ?? page(`b`), pages, closed: [], words, act: actions() }))).toBe(
            `Reload | Duplicate | Copy address | — | Close tab | Close other tabs`,
        );
    });

    test(`offers no second one of what has only one tab, and the settings of what has them`, () => {
        const act = { ...actions(), duplicate: undefined, settings: () => act.calls.push(`settings`) };
        const menu = tabMenu({ page: page(`a`), pages: [page(`a`)], closed: [], words: { ...words, settings: `Settings` }, act });
        expect(rows(menu)).toBe(`Reload | Copy address | Settings | — | Close tab`);
        run(menu, `Settings`);
        expect(act.calls).toEqual([`settings`]);
    });

    test(`mutes a tab the window can say the sound of, and unmutes a muted one`, () => {
        const act = actions();
        const playing = page(`a`, { audible: true, muted: false });
        const playingMenu = tabMenu({ page: playing, pages: [playing], closed: [], words, act });
        expect(rows(playingMenu)).toContain(`Duplicate | Mute tab | Copy address`);
        run(playingMenu, `Mute tab`);
        const muted = page(`a`, { audible: true, muted: true });
        run(tabMenu({ page: muted, pages: [muted], closed: [], words, act }), `Unmute tab`);
        expect(act.calls).toEqual([`mute`, `unmute`]);
        // A window that cannot say (an agent's) offers no mute at all.
        expect(rows(tabMenu({ page: page(`a`), pages: [page(`a`)], closed: [], words, act }))).not.toContain(`Mute`);
        expect(rows(tabMenu({ page: playing, pages: [playing], closed: [], words, act: { ...act, mute: undefined } }))).not.toContain(`Mute`);
    });

    test(`brings back the last closed tab, or one of the recently closed by its name`, () => {
        const act = actions();
        const closed: BrowserClosedTab[] = [
            { id: `c2`, url: `https://news.test/story`, title: `A story`, closedAt: 2 },
            { id: `c1`, url: `https://plain.test/path`, closedAt: 1 },
        ];
        const menu = tabMenu({ page: page(`a`), pages: [page(`a`)], closed, words, act });
        expect(rows(menu)).toBe(`Reload | Duplicate | Copy address | — | Close tab | — | Reopen closed tab | Recently closed [A story | plain.test]`);
        run(menu, `Reopen closed tab`);
        run(menu, `plain.test`);
        expect(act.calls).toEqual([`reopen:last`, `reopen:c1`]);
    });

    test(`every row does its own thing`, () => {
        const act = actions();
        const pages = [page(`a`), page(`b`), page(`c`)];
        const menu = tabMenu({ page: pages[0] ?? page(`a`), pages, closed: [], words, act });
        for (const label of [`Reload`, `Duplicate`, `Copy address`, `Close tab`, `Close other tabs`, `Close tabs to the right`]) {
            run(menu, label);
        }
        expect(act.calls).toEqual([`reload`, `duplicate`, `copy`, `close`, `closeOthers`, `closeRight`]);
    });

    test(`a tab that can be in a window of its own is taken there, or put back from it, a new one too`, () => {
        const [front, calls] = [page(`a`), [] as string[]];
        const act = { ...actions(), mute: undefined, ownWindow: { out: false, move: () => calls.push(`moved`) } };
        const own = { ...words, takeOut: `Move to its own window`, putBack: `Put back` };
        const menu = tabMenu({ page: front, pages: [front], closed: [], words: own, act });
        expect(rows(menu)).toBe(`Reload | Duplicate | Move to its own window | Copy address | — | Close tab`);
        run(menu, `Move to its own window`);
        expect(calls).toEqual([`moved`]);
        const blank = page(`b`, { url: `` });
        const out = { ...act, ownWindow: { ...act.ownWindow, out: true } };
        expect(rows(tabMenu({ page: blank, pages: [blank], closed: [], words: own, act: out }))).toBe(`Reload | Put back | — | Close tab`);
    });

    test(`a tab that can be pinned says which it is, and closing the others leaves the pinned`, () => {
        const act = actions();
        const pinning = { ...act, pin: (held: boolean) => void act.calls.push(held ? `pin` : `unpin`) };
        const pages = [page(`a`), page(`b`), page(`c`)];
        const said = { ...words, pin: `Pin tab`, unpin: `Unpin tab` };
        const other = tabMenu({ page: page(`c`), pages, pinned: new Set([`a`, `b`]), closed: [], words: said, act: pinning });
        expect(rows(other)).toBe(`Reload | Duplicate | Pin tab | Copy address | — | Close tab`);
        const held = tabMenu({ page: page(`a`), pages, pinned: new Set([`a`, `b`]), closed: [], words: said, act: pinning });
        expect(rows(held)).toBe(`Reload | Duplicate | Unpin tab | Copy address | — | Close tab | Close other tabs | Close tabs to the right`);
        run(other, `Pin tab`);
        run(held, `Unpin tab`);
        expect(act.calls).toEqual([`pin`, `unpin`]);
    });
});
