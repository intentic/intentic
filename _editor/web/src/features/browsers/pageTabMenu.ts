import type { BrowserClosedTab, BrowserPage } from "@intentic/sandbox-contract/schemas/terminal";
import type { IconName } from "@intentic/ui";
import type { MenuItem } from "primevue/menuitem";

// A web page tab's own menu, as a browser's right-click on a tab offers it: reload, a copy beside it, mute, copy its
// address, open it in the reader's own browser, then the closes (it, the others, the ones after it), then bringing a
// closed one back (the last, or one of the recently closed by name). What each row does is the caller's; this decides
// only which rows a tab has and what they say. A row that would do nothing (close the others of a lone tab, reopen with
// nothing closed) is left out rather than greyed, so the menu stays short.

export interface TabMenuJoin {
    readonly label: string;
    // What the row does, or the rows it opens: a new tab, then the ones that are open.
    readonly run?: (() => void) | undefined;
    readonly among?: readonly { readonly label: string; readonly icon: IconName; readonly run: () => void }[] | undefined;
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
    readonly toWindow?: readonly { readonly label: string; readonly monitor: boolean; readonly run: () => void }[] | undefined;
    readonly copyAddress: () => void;
    // Present on a tab of another computer's browser: its address, never its sign-ins, in the reader's own.
    readonly openInYours?: (() => void) | undefined;
    // Present on a sandbox's own tab.
    readonly settings?: (() => void) | undefined;
    // Present on a tab of this computer's browser: the sandboxes its page can be opened in, by name.
    readonly openInSandbox?: readonly { readonly label: string; readonly run: () => void }[] | undefined;
    readonly close: () => void;
    readonly closeOthers: () => void;
    readonly closeRight: () => void;
    // One closed tab by its id, or the last one closed.
    readonly reopen: (closedId?: string) => void;
}

export interface TabMenuWords {
    readonly reload: string;
    readonly duplicate: string;
    readonly settings?: string | undefined;
    readonly pin?: string | undefined;
    readonly unpin?: string | undefined;
    readonly pinnedPage?: string | undefined;
    readonly newWindow?: string | undefined;
    readonly mute: string;
    readonly unmute: string;
    readonly copyAddress: string;
    readonly openInYours: string;
    readonly close: string;
    readonly closeOthers: string;
    readonly closeRight: string;
    readonly reopen: string;
    readonly recentlyClosed: string;
}

const BLANK = `about:blank`;
const NONE_PINNED: ReadonlySet<string> = new Set();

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

const muteRows = ({ page, words, act }: TabMenuInput): MenuItem[] => {
    const { mute } = act;
    if (mute === undefined || (page.audible === undefined && page.muted === undefined)) {
        return [];
    }
    return page.muted === true
        ? [{ label: words.unmute, icon: `volume-up`, command: () => mute(false) }]
        : [{ label: words.mute, icon: `volume-off`, command: () => mute(true) }];
};

const pinRows = ({ page, pinned = NONE_PINNED, words, act }: TabMenuInput): MenuItem[] => {
    const { pin, pinnedPage } = act;
    const held = pinned.has(page.id);
    return [
        ...(pinnedPage === undefined ? [] : [{ label: words.pinnedPage, icon: `home`, command: pinnedPage }]),
        ...(pin === undefined ? [] : [{ label: held ? words.unpin : words.pin, icon: `pin`, command: () => pin(!held) }]),
    ];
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

const placeRows = ({ words, act }: TabMenuInput): MenuItem[] => [
    ...amongRows(act.join, `join-tabs`),
    // The first names the kind of row it is for the one after it too, as closing does.
    ...(act.separate ?? []).map(({ label, run }, at) => ({ label, icon: at === 0 ? `separate-tabs` : undefined, command: run })),
    ...(act.newWindow === undefined ? [] : [{ label: words.newWindow, icon: `browsers`, command: act.newWindow }]),
    ...(act.toWindow ?? []).map(({ label, monitor, run }) => ({ label, icon: monitor ? `desktop` : `browsers`, command: run })),
];

// Where else its page can be opened: the reader's own browser, or a sandbox's.
const elsewhereRows = ({ words, act }: TabMenuInput): MenuItem[] => [
    ...(act.openInYours === undefined ? [] : [{ label: words.openInYours, icon: `external-link`, command: act.openInYours }]),
    ...(act.openInSandbox ?? []).map(({ label, run }) => ({ label, icon: `box`, command: run })),
];

// What the page in the tab can have done to it; a new tab has no address to copy, pin or open again.
const pageRows = (input: TabMenuInput): MenuItem[] => {
    const { page, words, act } = input;
    const reload: MenuItem = { label: words.reload, icon: `refresh`, command: act.reload };
    if (input.program === true) {
        return placeRows(input);
    }
    if (page.url === `` || page.url === BLANK) {
        return [reload, ...amongRows(act.openWith, `users`), ...placeRows(input), ...muteRows(input)];
    }
    return [
        reload,
        ...(act.duplicate === undefined ? [] : [{ label: words.duplicate, icon: `clone`, command: act.duplicate }]),
        ...amongRows(act.openWith, `users`),
        ...pinRows(input),
        ...placeRows(input),
        ...muteRows(input),
        { label: words.copyAddress, icon: `copy`, command: act.copyAddress },
        ...elsewhereRows(input),
        ...(act.settings === undefined ? [] : [{ label: words.settings, icon: `sliders-h`, command: act.settings }]),
    ];
};

const closeRows = ({ page, pages, pinned = NONE_PINNED, words, act }: TabMenuInput): MenuItem[] => {
    const at = pages.findIndex((listed) => listed.id === page.id);
    const goes = (listed: BrowserPage): boolean => listed.id !== page.id && !pinned.has(listed.id);
    return [
        { label: words.close, icon: `times`, command: act.close },
        ...(pages.some(goes) ? [{ label: words.closeOthers, command: act.closeOthers }] : []),
        ...(at >= 0 && pages.slice(at + 1).some(goes) ? [{ label: words.closeRight, command: act.closeRight }] : []),
    ];
};

const reopenRows = ({ closed, words, act }: TabMenuInput): MenuItem[] =>
    closed.length === 0
        ? []
        : [
              { separator: true },
              { label: words.reopen, icon: `undo`, command: () => act.reopen() },
              {
                  label: words.recentlyClosed,
                  icon: `history`,
                  items: closed.map((tab) => ({ label: closedLabel(tab), hint: tab.url, command: () => act.reopen(tab.id) })),
              },
          ];

export const tabMenu = (input: TabMenuInput): MenuItem[] => {
    const own = pageRows(input);
    return [...own, ...(own.length === 0 ? [] : [{ separator: true }]), ...closeRows(input), ...reopenRows(input)];
};
