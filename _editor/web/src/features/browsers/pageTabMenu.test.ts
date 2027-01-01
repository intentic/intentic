import type { BrowserPage } from "@intentic/sandbox-contract/schemas/terminal";
import { menuPresses, quickOf } from "@intentic/ui";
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
    newWindow: `Move to a new window`,
    newWindowName: `New window`,
    moveTo: `Move to`,
    yoursName: `Your browser`,
    openIn: `Open in`,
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

// The menu as a line of its rows, a separator as `—`, the strip's presses in angle brackets and a submenu's rows in square
// ones after its label.
const rows = (items: readonly MenuItem[]): string => items.map(row).join(` | `);
const row = (item: MenuItem): string => {
    const quick = quickOf(item);
    return item.separator === true
        ? `—`
        : quick !== undefined
          ? `<${rows(quick)}>`
          : item.items === undefined
            ? String(item.label)
            : `${String(item.label)} [${rows(item.items)}]`;
};

const run = (items: readonly MenuItem[], label: string): void => {
    const item = menuPresses(items).find((candidate) => candidate.label === label);
    item?.command?.({ originalEvent: new Event(`click`), item });
};

// What is done to any page, side by side on top.
const ANY = `<Reload | Duplicate | Copy address>`;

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
            toWindow: [{ label: `Move to Dell`, name: `Dell`, icon: `desktop` as const, run: said(`dell`) }],
        };
        const menu = (more: { program?: boolean } = {}): readonly MenuItem[] =>
            tabMenu({ page: page(`a`), pages: [page(`a`)], closed: [], words, act: { ...act, ...places }, ...more });
        const [all, close] = [`Join with GitHub | Separate this tab | Separate all tabs | Move to [New window | Dell]`, `— | Close tab`];
        expect(rows(menu())).toBe(`${ANY} | — | ${all} | ${close}`);
        expect(rows(menu({ program: true }))).toBe(`${all} | ${close}`);
        expect(rows(tabMenu({ page: page(`a`), program: true, pages: [page(`a`)], closed: [], words, act }))).toBe(`Close tab`);
        run(menu(), `Join with GitHub`);
        run(menu(), `Dell`);
        expect(act.calls).toEqual([`join`, `dell`]);
        const alone = tabMenu({ page: page(`a`), pages: [page(`a`)], closed: [], words, act: { ...act, toWindow: places.toWindow } });
        expect(rows(alone)).toBe(`${ANY} | — | Move to Dell | ${close}`);
    });

    test(`opens its page in the reader's own browser or a sandbox, by name behind one row once there are more`, () => {
        const act = actions();
        const sandbox = (name: string) => ({ label: `Open in ${name}`, name, icon: `box` as const, run: () => void act.calls.push(name) });
        const menu = (more: Partial<TabMenuActions>, at = page(`a`)): readonly MenuItem[] =>
            tabMenu({ page: at, pages: [at], closed: [], words, act: { ...act, ...more } });
        expect(rows(menu({ openInSandbox: [sandbox(`web`)] }))).toBe(`${ANY} | — | Open in web | — | Close tab`);
        const several = menu({ openInYours: () => act.calls.push(`yours`), openInSandbox: [sandbox(`web`), sandbox(`api`)] });
        expect(rows(several)).toBe(`${ANY} | — | Open in [Your browser | web | api] | — | Close tab`);
        run(several, `api`);
        expect(act.calls).toEqual([`api`]);
        expect(rows(menu({ openInSandbox: [sandbox(`web`)] }, page(`a`, { url: `` })))).toBe(`Reload | — | Close tab`);
    });

    test(`brings back the one closed tab by its own row, and lists more newest first behind one`, () => {
        const act = actions();
        const gone = (id: string) => ({ id, url: `https://${id}.gone.test/`, closedAt: 1 });
        const menu = (closed: readonly ReturnType<typeof gone>[]): readonly MenuItem[] => tabMenu({ page: page(`a`), pages: [page(`a`)], closed, words, act });
        const one = menu([gone(`x`)]);
        expect(rows(one)).toBe(`${ANY} | — | Close tab | — | Reopen closed tab`);
        run(one, `Reopen closed tab`);
        const two = menu([gone(`x`), gone(`y`)]);
        expect(rows(two)).toBe(`${ANY} | — | Close tab | — | Recently closed [x.gone.test | y.gone.test]`);
        run(two, `y.gone.test`);
        expect(act.calls).toEqual([`reopen:last`, `reopen:y`]);
    });

    test(`opens its page with another account, of those there are or one to be named, and a new tab too`, () => {
        const act = actions();
        const said = (what: string) => (): void => void act.calls.push(what);
        const menu = (openWith: TabMenuActions[`openWith`], at = page(`a`)): readonly MenuItem[] =>
            tabMenu({ page: at, pages: [at], closed: [], words, act: { ...act, openWith } });
        const first = menu({ label: `Open as`, run: said(`name one`) });
        expect(rows(first)).toBe(`${ANY} | — | Open as | — | Close tab`);
        run(first, `Open as`);
        const among = [`Usual`, `Work`].map((label) => ({ label, icon: `user` as const, run: said(label) }));
        const some = menu({ label: `Open as`, among }, page(`a`, { url: `` }));
        expect(rows(some)).toBe(`Reload | — | Open as [Usual | Work] | — | Close tab`);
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
            `${ANY} | — | Close tab | Close other tabs`,
        );
    });

    test(`a tab that can be pinned says which it is, and closing the others leaves the pinned`, () => {
        const act = actions();
        const pinning = { ...act, pin: (held: boolean) => void act.calls.push(held ? `pin` : `unpin`) };
        const pages = [page(`a`), page(`b`), page(`c`)];
        const said = { ...words, pin: `Pin tab`, unpin: `Unpin tab` };
        const other = tabMenu({ page: page(`c`), pages, pinned: new Set([`a`, `b`]), closed: [], words: said, act: pinning });
        expect(rows(other)).toBe(`<Reload | Duplicate | Pin tab | Copy address> | — | Close tab`);
        const held = tabMenu({ page: page(`a`), pages, pinned: new Set([`a`, `b`]), closed: [], words: said, act: pinning });
        expect(rows(held)).toBe(`<Reload | Duplicate | Unpin tab | Copy address> | — | Close tab | Close other tabs | Close tabs to the right`);
        // Where a reader who came for the row learns the press that does without it.
        const taught = tabMenu({ page: page(`c`), pages, closed: [], words: { ...said, pinBy: `Double-click`, closeBy: `Middle-click` }, act: pinning });
        expect(menuPresses(taught).flatMap((one) => (one[`shortcut`] === undefined ? [] : [[one.label, one[`shortcut`]]]))).toEqual([
            [`Pin tab`, `Double-click`],
            [`Close tab`, `Middle-click`],
        ]);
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
        expect(rows(strayed)).toStartWith(`<Reload | Duplicate | Unpin tab | Copy address> | — | Back to pinned page | — | `);
        run(strayed, `Back to pinned page`);
        expect(act.calls.at(-1)).toBe(`home`);
    });
});
