import "@intentic/testing/dom";
import { t } from "@intentic/ui/i18n";
import type { LocalBrowserAct, LocalBrowserState, LocalBrowserTab } from "../../app/environments/localHost";
import { browserCommands, type CommandHands } from "./browserCommands";

const PAGE: LocalBrowserTab = { id: 3, url: `https://news.test/`, title: `News`, loading: false, back: false, forward: false };

const made = (tab: Partial<LocalBrowserTab> = {}, more: Partial<LocalBrowserState> = {}, hands: Partial<CommandHands> = {}) => {
    const said: unknown[] = [];
    const says = (asked: LocalBrowserAct): void => void said.push(asked);
    const commands = browserCommands(
        t,
        { tabs: [{ ...PAGE, ...tab }], active: 3, laid: [], closed: [], ...more },
        {
            act: says,
            toPage: says,
            newWindow: (isPrivate) => void said.push(isPrivate ? `private` : `window`),
            history: () => void said.push(`history`),
            passwords: (view) => void said.push(view),
            ...hands,
        },
    );
    return { said, commands, ids: commands.map(({ id }) => id), run: (id: string) => commands.find((one) => one.id === id)?.run() };
};

it(`has in the menu what has no sign of its own on the bar`, () => {
    const { commands } = made({ readable: true, zoom: 150 }, { closed: [PAGE] });
    expect(commands.filter(({ listed }) => listed !== true).map(({ id }) => id)).toEqual([`reopen`, `pin`, `read`, `resetZoom`]);
});

it(`offers only what can be done now`, () => {
    expect(made().ids).toEqual([`newTab`, `newWindow`, `newPrivate`, `history`, `find`, `passwords`, `importPasswords`, `pin`]);
    // On a screen there is one window, a new tab has no words and nothing to pin, and a private one takes no passwords in.
    expect(made({ url: `` }, { screen: true, private: true }).ids).toEqual([`desktop`, `newTab`, `newPrivate`, `history`, `passwords`]);
    expect(made({}, { hides: { count: 0 } }).ids).toContain(`hide`);
    const open = (): void => {};
    expect(made({}, {}, { translate: open, downloads: open, accounts: open, video: open }).ids).toEqual(
        expect.arrayContaining([`translate`, `downloads`, `accounts`, `video`]),
    );
});

it(`has one row for a new tab, which on a screen is the desktop`, () => {
    const rowsOf = (...given: Parameters<typeof made>) => made(...given).ids.filter((id) => id === `newTab` || id === `desktop`);
    expect([rowsOf(), rowsOf({}, { screen: true }), rowsOf({ url: `` }, { screen: true })]).toEqual([[`newTab`], [`desktop`], []]);
    // Half of a split is no desktop, so the way there is still offered.
    expect(rowsOf({ url: ``, split: 1 }, { screen: true })).toEqual([`desktop`]);
    const { said, run } = made({}, { screen: true });
    run(`desktop`);
    const plain = made();
    plain.run(`newTab`);
    expect([said, plain.said]).toEqual([[{ do: `desktop` }], [{ do: `open` }]]);
});

it(`does the reverse of what is so already`, () => {
    const { said, run } = made({ pinned: true, reading: { at: 0, here: true } }, { small: true });
    run(`small`);
    run(`pin`);
    run(`read`);
    run(`newPrivate`);
    expect(said).toEqual([{ do: `small`, on: false }, { do: `pin`, id: 3, pinned: false }, { do: `read`, id: 3, on: false }, `private`]);
});

it(`folds the bar where it can be, in the word for what is in front`, () => {
    const at = (tab: Partial<LocalBrowserTab>, fold: boolean, foldArrow?: true) => {
        const { commands, said, run } = made(tab, { fold, ...(foldArrow ? { foldArrow } : {}) });
        run(`fold`);
        return { name: commands.find(({ id }) => id === `fold`)?.name, listed: commands.find(({ id }) => id === `fold`)?.listed, said };
    };
    expect(at({}, false)).toEqual({ name: t(`local.browser.fold.site`), listed: true, said: [{ do: `fold`, id: 3, on: true }] });
    expect(at({ program: `app` }, false).name).toBe(t(`local.browser.fold.app`));
    // The tab in front has the arrow for it.
    expect(at({}, true)).toEqual({ name: t(`local.browser.fold.show`), listed: undefined, said: [{ do: `fold`, id: 3, on: false }] });
    expect(at({}, false, true)).toEqual({ name: t(`local.browser.fold.site`), listed: undefined, said: [{ do: `fold`, id: 3, on: true }] });
});

it(`prints a website's page, where the browser has printers to ask`, () => {
    const { said, run } = made({}, { prints: true });
    run(`print`);
    expect(said).toEqual([{ do: `print`, id: 3 }]);
    expect(made().ids).not.toContain(`print`);
    // A file prints itself by its viewer's own button, and a new tab has nothing on it.
    for (const tab of [{ url: `` }, { url: `file:///home/me/Bill.pdf` }]) {
        expect(made(tab, { prints: true }).ids).not.toContain(`print`);
    }
});
