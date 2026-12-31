import type { TypedT } from "@intentic/ui/i18n";
import type { LocalBrowserAct, LocalBrowserState, LocalBrowserTab } from "../../app/environments/localHost";
import type { CommandCandidate } from "../../features/browsers/omnibox/rank";
import { desktopOf, fileIconOf, hasWords } from "./localTabs";

/* WHAT THE BROWSER DOES (2026-12-29): the rows of its menu, and more that is found by its name in the address bar and under the
   +. One list, so a thing goes by one name and is offered in both under the same terms. What has a sign of its own on the bar is
   no row of the menu. Pure. */

export interface BrowserCommand extends CommandCandidate {
    readonly run: () => void;
    /** It is a row of the menu too. */
    readonly listed?: true;
}

export interface CommandHands {
    readonly act: (asked: LocalBrowserAct) => void;
    /** The same, and the page has the keyboard again. */
    readonly toPage: (asked: LocalBrowserAct) => void;
    readonly newWindow: (isPrivate: boolean) => void;
    readonly history: () => void;
    readonly passwords: (view: `kept` | `import`) => void;
    /** Each none where there is nothing of it to open. */
    readonly translate?: (() => void) | undefined;
    readonly downloads?: (() => void) | undefined;
    readonly accounts?: (() => void) | undefined;
    readonly video?: (() => void) | undefined;
}

const foldName = (t: TypedT, isFolded: boolean, front: LocalBrowserTab): string => {
    if (isFolded) {
        return t(`local.browser.fold.show`);
    }
    return front.drawn === undefined && front.program === undefined ? t(`local.browser.fold.site`) : t(`local.browser.fold.app`);
};

export const browserCommands = (t: TypedT, state: LocalBrowserState | undefined, hands: CommandHands): readonly BrowserCommand[] => {
    const isScreen = state?.screen === true;
    const front = state?.tabs.find((tab) => tab.id === state.active);
    const isPage = front !== undefined && front.url !== ``;
    const { translate, downloads, accounts, video } = hands;
    const all: readonly (BrowserCommand | undefined | false)[] = [
        // A new tab of a screen's is its desktop, and goes by that name alone; among the private ones it is a tab.
        isScreen &&
            desktopOf(state) === undefined && {
                id: `desktop`,
                icon: `screen`,
                name: t(`shared.desktop`),
                listed: true,
                run: () => hands.act({ do: `desktop` }),
            },
        (!isScreen || state.private === true) && {
            id: `newTab`,
            icon: `plus`,
            name: t(`browsers.browsers.newTab`),
            listed: true,
            run: () => hands.act({ do: `open` }),
        },
        // A screen has one strip, which is a window's: there is no other to open on it.
        !isScreen && { id: `newWindow`, icon: `browsers`, name: t(`local.browser.newWindow`), listed: true, run: () => hands.newWindow(false) },
        {
            id: `newPrivate`,
            icon: `eye-slash`,
            name: isScreen ? t(`local.browser.newPrivateTab`) : t(`local.browser.newPrivateWindow`),
            listed: true,
            run: () => hands.newWindow(true),
        },
        { id: `history`, icon: `history`, name: t(`browsers.history.title`), listed: true, run: hands.history },
        front !== undefined &&
            hasWords(front) && {
                id: `find`,
                icon: `search`,
                name: t(`local.browser.findInPage`),
                listed: true,
                run: () => hands.act({ do: `find`, id: front.id }),
            },
        // What is no website's prints what it shows by a button of its own.
        state?.prints === true &&
            isPage &&
            front.drawn === undefined &&
            front.program === undefined &&
            fileIconOf(front) === undefined && {
                id: `print`,
                icon: `print`,
                name: t(`local.browser.print.menu`),
                listed: true,
                run: () => hands.act({ do: `print`, id: front.id }),
            },
        // Where the tab in front has an arrow for it, that is the way.
        front !== undefined &&
            state?.fold !== undefined && {
                id: `fold`,
                icon: state.fold ? `chevron-down` : `chevron-up`,
                name: foldName(t, state.fold, front),
                ...(state.fold || state.foldArrow === true ? {} : { listed: true }),
                run: () => hands.toPage({ do: `fold`, id: front.id, on: state.fold !== true }),
            },
        translate && { id: `translate`, icon: `translate`, name: t(`local.browser.translate.menu`), listed: true, run: translate },
        downloads && { id: `downloads`, icon: `download`, name: t(`browsers.tools.downloads`), listed: true, run: downloads },
        accounts && { id: `accounts`, icon: `users`, name: t(`local.browser.accounts.title`), listed: true, run: accounts },
        { id: `passwords`, icon: `key`, name: t(`local.browser.passwords`), listed: true, run: () => hands.passwords(`kept`) },
        state?.private !== true && {
            id: `importPasswords`,
            icon: `arrow-down-left`,
            name: t(`local.browser.importPasswords`),
            listed: true,
            run: () => hands.passwords(`import`),
        },
        video && { id: `video`, icon: `video`, name: t(`local.browser.h264.title`), listed: true, run: video },
        (state?.closed.length ?? 0) > 0 && {
            id: `reopen`,
            icon: `undo`,
            name: t(`browsers.browsers.reopenClosedTab`),
            run: () => hands.toPage({ do: `reopen` }),
        },
        isPage && {
            id: `pin`,
            icon: `pin`,
            name: front.pinned === true ? t(`local.browser.unpinTab`) : t(`local.browser.pinTab`),
            run: () => hands.toPage({ do: `pin`, id: front.id, pinned: front.pinned !== true }),
        },
        front !== undefined &&
            (front.readable === true || front.reading !== undefined) && {
                id: `read`,
                icon: `book`,
                name: t(`local.browser.readingView`),
                run: () => hands.toPage({ do: `read`, id: front.id, on: front.reading === undefined }),
            },
        state?.small !== undefined && {
            id: `small`,
            icon: `picture-in-picture`,
            name: state.small ? t(`local.browser.playing.notSmall`) : t(`local.browser.playing.small`),
            run: () => hands.toPage({ do: `small`, on: state.small !== true }),
        },
        state?.hides !== undefined &&
            front !== undefined && {
                id: `hide`,
                icon: `eraser`,
                name: t(`local.browser.hiding.hide`),
                run: () => hands.act({ do: `hide`, id: front.id, how: `on` }),
            },
        front?.zoom !== undefined && {
            id: `resetZoom`,
            icon: `expand`,
            name: t(`local.browser.resetZoom`),
            run: () => hands.toPage({ do: `resetZoom`, id: front.id }),
        },
    ];
    return all.filter((command) => command !== undefined && command !== false);
};
