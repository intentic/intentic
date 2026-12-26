import type { BrowserClosedTab, BrowserPage } from "@intentic/sandbox-contract/schemas/terminal";
import type { MenuItem } from "primevue/menuitem";

// A web page tab's own menu, as a browser's right-click on a tab offers it: reload, a copy beside it, mute, copy its
// address, open it in the reader's own browser, then the closes (it, the others, the ones after it), then bringing a
// closed one back (the last, or one of the recently closed by name). What each row does is the caller's; this decides
// only which rows a tab has and what they say. A row that would do nothing (close the others of a lone tab, reopen with
// nothing closed) is left out rather than greyed, so the menu stays short.

export interface TabMenuActions {
    readonly reload: () => void;
    // Absent where a second one of it would be the same one.
    readonly duplicate?: (() => void) | undefined;
    // Present where a tab can be pinned (this computer's own browser).
    readonly pin?: ((pinned: boolean) => void) | undefined;
    // Present where the window can mute a tab (the person's own window); absent, the row is not offered.
    readonly mute?: ((muted: boolean) => void) | undefined;
    // Present where a tab can be in a window of its own: taken there, or, in one, put back on the strip.
    readonly ownWindow?: { readonly out: boolean; readonly move: () => void } | undefined;
    readonly copyAddress: () => void;
    // Present on a tab of another computer's browser: its address, never its sign-ins, in the reader's own.
    readonly openInYours?: (() => void) | undefined;
    // Present on a sandbox's own tab.
    readonly settings?: (() => void) | undefined;
    // Present on a sandbox's tab on a screen with a dock: put into it, or taken out.
    readonly dock?: { readonly held: boolean; readonly turn: () => void } | undefined;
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
    readonly keepInDock?: string | undefined;
    readonly removeFromDock?: string | undefined;
    readonly pin?: string | undefined;
    readonly unpin?: string | undefined;
    readonly takeOut?: string | undefined;
    readonly putBack?: string | undefined;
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
    const { pin } = act;
    const held = pinned.has(page.id);
    return pin === undefined ? [] : [{ label: held ? words.unpin : words.pin, icon: `pin`, command: () => pin(!held) }];
};

const windowRows = ({ words, act: { ownWindow } }: TabMenuInput): MenuItem[] =>
    ownWindow === undefined
        ? []
        : [{ label: ownWindow.out ? words.putBack : words.takeOut, icon: `picture-in-picture`, command: ownWindow.move }];

const dockRows = ({ words, act: { dock } }: TabMenuInput): MenuItem[] =>
    dock === undefined ? [] : [{ label: dock.held ? words.removeFromDock : words.keepInDock, icon: `dock`, command: dock.turn }];

// Where else its page can be opened: the reader's own browser, or a sandbox's.
const elsewhereRows = ({ words, act }: TabMenuInput): MenuItem[] => [
    ...(act.openInYours === undefined ? [] : [{ label: words.openInYours, icon: `external-link`, command: act.openInYours }]),
    ...(act.openInSandbox ?? []).map(({ label, run }) => ({ label, icon: `box`, command: run })),
];

// What the page in the tab can have done to it; a new tab has no address to copy, pin or open again.
const pageRows = (input: TabMenuInput): MenuItem[] => {
    const { page, words, act } = input;
    const reload: MenuItem = { label: words.reload, icon: `refresh`, command: act.reload };
    if (page.url === `` || page.url === BLANK) {
        return [reload, ...windowRows(input), ...muteRows(input)];
    }
    return [
        reload,
        ...(act.duplicate === undefined ? [] : [{ label: words.duplicate, icon: `clone`, command: act.duplicate }]),
        ...pinRows(input),
        ...windowRows(input),
        ...dockRows(input),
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

export const tabMenu = (input: TabMenuInput): MenuItem[] => [...pageRows(input), { separator: true }, ...closeRows(input), ...reopenRows(input)];
