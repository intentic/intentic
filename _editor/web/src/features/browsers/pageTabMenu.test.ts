import type { BrowserPage } from "@intentic/sandbox-contract/schemas/terminal";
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
    newWindow: `New window`,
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
    test(`has where else it can stand, and of a program's window that alone`, () => {
        const act = actions();
        const said = (what: string) => (): void => void act.calls.push(what);
        const places = {
            join: { label: `Join with GitHub`, run: said(`join`) },
            separate: [
                { label: `Separate this tab`, run: said(`one`) },
                { label: `Separate all tabs`, run: said(`all`) },
            ],
            newWindow: said(`window`),
            toWindow: [{ label: `Move to Dell`, monitor: true, run: said(`dell`) }],
        };
        const menu = (more: { program?: boolean } = {}): readonly MenuItem[] =>
            tabMenu({ page: page(`a`), pages: [page(`a`)], closed: [], words, act: { ...act, ...places }, ...more });
        const [all, close] = [`Join with GitHub | Separate this tab | Separate all tabs | New window | Move to Dell`, `— | Close tab`];
        expect(rows(menu())).toBe(`Reload | Duplicate | ${all} | Copy address | ${close}`);
        expect(rows(menu({ program: true }))).toBe(`${all} | ${close}`);
        expect(rows(tabMenu({ page: page(`a`), program: true, pages: [page(`a`)], closed: [], words, act }))).toBe(`Close tab`);
        run(menu(), `Join with GitHub`);
        run(menu(), `Move to Dell`);
        expect(act.calls).toEqual([`join`, `dell`]);
    });

    test(`opens its page with another account, of those there are or one to be named, and a new tab too`, () => {
        const act = actions();
        const said = (what: string) => (): void => void act.calls.push(what);
        const menu = (openWith: TabMenuActions[`openWith`], at = page(`a`)): readonly MenuItem[] =>
            tabMenu({ page: at, pages: [at], closed: [], words, act: { ...act, openWith } });
        const first = menu({ label: `Open as`, run: said(`name one`) });
        expect(rows(first)).toBe(`Reload | Duplicate | Open as | Copy address | — | Close tab`);
        run(first, `Open as`);
        const among = [`Usual`, `Work`].map((label) => ({ label, icon: `user` as const, run: said(label) }));
        const some = menu({ label: `Open as`, among }, page(`a`, { url: `` }));
        expect(rows(some)).toBe(`Reload | Open as [Usual | Work] | — | Close tab`);
        run(some, `Work`);
        expect(act.calls).toEqual([`name one`, `Work`]);
    });

    test(`lists the tabs one can be joined with where it names none`, () => {
        const act = actions();
        const among = [`New tab`, `GitHub`].map((label) => ({ label, icon: `globe` as const, run: () => void act.calls.push(label) }));
        const menu = tabMenu({
            page: page(`a`),
            program: true,
            pages: [page(`a`)],
            closed: [],
            words,
            act: { ...act, join: { label: `Join with`, among } },
        });
        expect(rows(menu)).toBe(`Join with [New tab | GitHub] | — | Close tab`);
        run(menu, `GitHub`);
        expect(act.calls).toEqual([`GitHub`]);
    });

    test(`leaves out what would do nothing: no others to close, none to the right, nothing to copy or duplicate`, () => {
        const lone = page(`a`, { url: `about:blank` });
        expect(rows(tabMenu({ page: lone, pages: [lone], closed: [], words, act: actions() }))).toBe(`Reload | — | Close tab`);
        const pages = [page(`a`), page(`b`)];
        expect(rows(tabMenu({ page: pages[1] ?? page(`b`), pages, closed: [], words, act: actions() }))).toBe(
            `Reload | Duplicate | Copy address | — | Close tab | Close other tabs`,
        );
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

        const away = { ...pinning, pinnedPage: () => void act.calls.push(`home`) };
        const strayed = tabMenu({
            page: page(`a`),
            pages,
            pinned: new Set([`a`]),
            closed: [],
            words: { ...said, pinnedPage: `Back to pinned page` },
            act: away,
        });
        expect(rows(strayed)).toStartWith(`Reload | Duplicate | Back to pinned page | Unpin tab | `);
        run(strayed, `Back to pinned page`);
        expect(act.calls.at(-1)).toBe(`home`);
    });
});
