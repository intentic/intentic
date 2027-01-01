import type { BrowserClosedTab, BrowserPage } from "@intentic/sandbox-contract/schemas/terminal";
import { foldRows, type IconName, menuGroups, quickRow } from "@intentic/ui";
import type { MenuItem } from "primevue/menuitem";

// A web page tab's own menu, as a browser's right-click on a tab offers it. What is done to any tab stands side by side on
// top (reload, a copy, pin, mute, its address); then what opens its page as somebody else or stands it elsewhere, each
// list of accounts, windows and sandboxes behind one row; then the closes; then what was closed. What each row does is the
// caller's; this decides only which rows a tab has and what they say. A row that would do nothing (close the others of a
// lone tab, reopen with nothing closed) is left out rather than greyed. With three accounts, two monitors and four
// sandboxes it was twenty-odd rows until 2026-12-29.

export interface TabMenuJoin {
    readonly label: string;
    // What the row does, or the rows it opens: a new tab, then the ones that are open.
    readonly run?: (() => void) | undefined;
    readonly among?: readonly { readonly label: string; readonly icon: IconName; readonly run: () => void }[] | undefined;
}

/** Somewhere else a tab can go or its page be opened: the row on its own, and its name where the row over it says the rest. */
export interface TabMenuPlace {
    readonly label: string;
    readonly name: string;
    readonly icon: IconName;
    readonly run: () => void;
}

export interface TabMenuActions {
    readonly reload: () => void;
    // Absent where a second one of it would be the same one.
    readonly duplicate?: (() => void) | undefined;
    // Present where its page can be opened signed in with another account: the ones there are, or, with none, one to be named.
    readonly openWith?: TabMenuJoin | undefined;
    // Present where a tab can be pinned (this computer's own browser).
    readonly pin?: ((pinned: boolean) => void) | undefined;
    // Present on a pinned tab that is not on the page it was pinned at.
    readonly pinnedPage?: (() => void) | undefined;
    // Present where the window can mute a tab (the person's own window); absent, the row is not offered.
    readonly mute?: ((muted: boolean) => void) | undefined;
    // Where else it can stand, each present where that would change something: side by side with another tab, the one it says or
    // one picked out of a list; by itself again, or all of them; in a window of its own; on another strip, by its name.
    readonly join?: TabMenuJoin | undefined;
    readonly separate?: readonly { readonly label: string; readonly run: () => void }[] | undefined;
    readonly newWindow?: (() => void) | undefined;
    readonly toWindow?: readonly TabMenuPlace[] | undefined;
    readonly copyAddress: () => void;
    // Present on a tab of another computer's browser: its address, never its sign-ins, in the reader's own.
    readonly openInYours?: (() => void) | undefined;
    // Present on a tab of this computer's browser: the sandboxes its page can be opened in, by name.
    readonly openInSandbox?: readonly TabMenuPlace[] | undefined;
    readonly close: () => void;
    readonly closeOthers: () => void;
    readonly closeRight: () => void;
    // One closed tab by its id, or the last one closed.
    readonly reopen: (closedId?: string) => void;
}

export interface TabMenuWords {
    readonly reload: string;
    readonly duplicate: string;
    readonly pin?: string | undefined;
    readonly unpin?: string | undefined;
    // The press on the tab itself that does the same, which the menu is where a reader learns.
    readonly pinBy?: string | undefined;
    readonly pinnedPage?: string | undefined;
    // Alone, and under `moveTo` beside the windows there are.
    readonly newWindow?: string | undefined;
    readonly newWindowName?: string | undefined;
    readonly moveTo?: string | undefined;
    readonly mute: string;
    readonly unmute: string;
    readonly copyAddress: string;
    // Alone, and under `openIn` beside the sandboxes there are.
    readonly openInYours: string;
    readonly yoursName: string;
    readonly openIn: string;
    readonly close: string;
    readonly closeBy?: string | undefined;
    readonly closeOthers: string;
    readonly closeRight: string;
    readonly reopen: string;
    readonly recentlyClosed: string;
}

const BLANK = `about:blank`;
const NONE_PINNED: ReadonlySet<string> = new Set();
const isBlank = ({ url }: BrowserPage): boolean => url === `` || url === BLANK;

// A closed tab's row: its title, else its site.
const closedLabel = (tab: BrowserClosedTab): string => {
    if (tab.title !== undefined && tab.title !== ``) {
        return tab.title;
    }
    return URL.canParse(tab.url) ? new URL(tab.url).host : tab.url;
};

export interface TabMenuInput {
    readonly page: BrowserPage;
    // What it shows is no page, but a program's window: there is nothing to load again, copy or pin.
    readonly program?: boolean | undefined;
    // The window's open tabs, in strip order.
    readonly pages: readonly BrowserPage[];
    // The pinned ones among them, which closing the others leaves.
    readonly pinned?: ReadonlySet<string> | undefined;
    readonly closed: readonly BrowserClosedTab[];
    readonly words: TabMenuWords;
    readonly act: TabMenuActions;
}

const mutePress = ({ page, words, act }: TabMenuInput): MenuItem[] => {
    const { mute } = act;
    if (mute === undefined || (page.audible === undefined && page.muted === undefined)) {
        return [];
    }
    return page.muted === true
        ? [{ label: words.unmute, icon: `volume-up`, command: () => mute(false) }]
        : [{ label: words.mute, icon: `volume-off`, command: () => mute(true) }];
};

const pinPress = ({ page, pinned = NONE_PINNED, words, act }: TabMenuInput): MenuItem[] => {
    const { pin } = act;
    const held = pinned.has(page.id);
    return pin === undefined ? [] : [{ label: held ? words.unpin : words.pin, icon: `pin`, shortcut: words.pinBy, command: () => pin(!held) }];
};

const amongRows = (join: TabMenuJoin | undefined, icon: IconName): MenuItem[] => {
    if (join === undefined) {
        return [];
    }
    const { label, run, among } = join;
    return [
        among === undefined
            ? { label, icon, command: () => run?.() }
            : { label, icon, items: among.map((row) => ({ label: row.label, icon: row.icon, command: row.run })) },
    ];
};

// The places a page can go to, one as its own row and more by name behind the row that says what becomes of it there.
const placesRows = (under: { readonly label: string | undefined; readonly icon: IconName }, places: readonly TabMenuPlace[]): MenuItem[] =>
    foldRows(
        { label: under.label ?? ``, icon: under.icon },
        places.map(({ label, name, icon, run }) => ({ label: places.length > 1 ? name : label, icon, command: run })),
    );

// Where the tab can stand: by another, by itself again, in another window.
const standRows = ({ words, act }: TabMenuInput): MenuItem[] => {
    const { newWindow } = act;
    return [
        ...amongRows(act.join, `join-tabs`),
        ...(act.separate ?? []).map(({ label, run }) => ({ label, icon: `separate-tabs`, command: run })),
        ...placesRows({ label: words.moveTo, icon: `browsers` }, [
            ...(newWindow === undefined ? [] : [{ label: words.newWindow ?? ``, name: words.newWindowName ?? ``, icon: `plus` as const, run: newWindow }]),
            ...(act.toWindow ?? []),
        ]),
    ];
};

// What is done to any page: a new tab has no address to copy, pin or open again, and a program's window is no page.
const pagePresses = (input: TabMenuInput): MenuItem[] => {
    const { words, act } = input;
    const reload: MenuItem = { label: words.reload, icon: `refresh`, command: act.reload };
    if (input.program === true) {
        return [];
    }
    if (isBlank(input.page)) {
        return [reload, ...mutePress(input)];
    }
    return [
        reload,
        ...(act.duplicate === undefined ? [] : [{ label: words.duplicate, icon: `clone`, command: act.duplicate }]),
        ...pinPress(input),
        ...mutePress(input),
        { label: words.copyAddress, icon: `copy`, command: act.copyAddress },
    ];
};

// Who and where else its page can be opened as: another account of this browser's, the reader's own browser, a sandbox's.
const openRows = (input: TabMenuInput): MenuItem[] => {
    const { words, act } = input;
    const { openInYours, pinnedPage } = act;
    if (input.program === true) {
        return [];
    }
    return [
        ...(pinnedPage === undefined ? [] : [{ label: words.pinnedPage, icon: `home`, command: pinnedPage }]),
        ...amongRows(act.openWith, `users`),
        ...(isBlank(input.page)
            ? []
            : placesRows({ label: words.openIn, icon: `external-link` }, [
                  ...(openInYours === undefined ? [] : [{ label: words.openInYours, name: words.yoursName, icon: `external-link` as const, run: openInYours }]),
                  ...(act.openInSandbox ?? []),
              ])),
    ];
};

const closeRows = ({ page, pages, pinned = NONE_PINNED, words, act }: TabMenuInput): MenuItem[] => {
    const at = pages.findIndex((listed) => listed.id === page.id);
    const goes = (listed: BrowserPage): boolean => listed.id !== page.id && !pinned.has(listed.id);
    return [
        { label: words.close, icon: `times`, shortcut: words.closeBy, command: act.close },
        ...(pages.some(goes) ? [{ label: words.closeOthers, command: act.closeOthers }] : []),
        ...(at >= 0 && pages.slice(at + 1).some(goes) ? [{ label: words.closeRight, command: act.closeRight }] : []),
    ];
};

// One closed is a row that brings it back; more are listed newest first behind one, the last closed being Ctrl+Shift+T's.
const reopenRows = ({ closed, words, act }: TabMenuInput): MenuItem[] =>
    closed.length === 1
        ? [{ label: words.reopen, icon: `undo`, command: () => act.reopen() }]
        : foldRows(
              { label: words.recentlyClosed, icon: `history` },
              closed.map((tab) => ({ label: closedLabel(tab), hint: tab.url, command: () => act.reopen(tab.id) })),
          );

export const tabMenu = (input: TabMenuInput): MenuItem[] =>
    menuGroups(quickRow(pagePresses(input)), [...openRows(input), ...standRows(input)], closeRows(input), reopenRows(input));
