import { closeOverlays, leaveUnasked, overlayBackSettled, overlayEntries } from "@intentic/ui";
import { receivePreferenceChange } from "@intentic/ui/preference";
import { type DaemonSession, DaemonSessionSchema } from "@intentic/sandbox-contract/schemas/system";
import { watch } from "vue";
import type { LocationQuery, RouteLocationNormalized, RouteLocationRaw, Router } from "vue-router";
import { z } from "zod";
import {
    ASK_QUERY,
    BACK_QUERY,
    BAR_QUERY,
    BOARD_QUERY,
    CALLS_QUERY,
    EMBED_QUERY,
    embedded,
    LOOK_QUERY,
    type NativeLook,
    type NativeMenuRow,
    nativeLook,
    nativeLookOf,
    nativeTakesBack,
    PASTE_QUERY,
    PHONE_QUERY,
    rememberLook,
    SETTINGS_QUERY,
    SHARE_QUERY,
    SHELL_QUERY,
    tellNative,
} from "../app/environments/nativeApp";
import { PHONE_KEYS } from "../app/accountPreferenceKeys";
import { installNativeBar, setNativeBar } from "../app/environments/nativeBar";
import { nativeHungUp } from "../app/environments/nativeCall";
import { askEarlier, nativeCardPressed, nativeMenu, tellCardsAgain } from "../app/environments/nativeCardPresses";
import { nativeShellPressed, tellShellAgain } from "../app/environments/nativeShellPresses";
import { returnPath } from "../lib/routes/signIn";
import { tellWhenDrawn } from "../lib/windows/nativeDrawn";
import { legacyPathOf, legacySandbox, page, type PageLink, parseAppPath, topPath } from "@intentic/sandbox-contract/app-routes";
import { linkOf, sandboxOfAddress } from "../lib/routes/links";
import { AGENT_VIEW, CHANGES_VIEW, WHOLE_VIEW } from "../lib/routes/phoneScreens";
import { useSkin } from "../skins/useSkin";
import { linkedConversation } from "./conversationLink";

// THE ANDROID APP'S HALF OF THE ROUTER (app/environments/nativeApp.ts says what the app is). Installed only in its
// WebView, so a browser gets none of it:
// - a navigation to a screen the app draws itself is handed to it (`intenticNative.open`) and goes nowhere here, whoever
//   started it: a link, a press, a redirect, a guard sending a signed-out reader to /login;
// - the app's back gesture and toolbar ask this page for a step back through `intenticEmbed.back()`, which answers
//   whether there was one, so the app closes the WebView when there was not. A page's own way back (`router.back()`)
//   keeps to the same rule: with no step of the page's left it is the app's to answer (the `back` message), since what
//   lies under the entry the app opened is whatever this page showed before, in another tab or over another conversation;
// - the app shows another route in the warm page with `intenticEmbed.open(path)`, hands over the look it wears with
//   `setLook`, says whether its own bar stands over the page with `setBar` (nativeBar.ts), hands over a daemon session
//   it already holds with `adoptSession`, and passes on Hang up from its call's notification with `hangUp` (nativeCall.ts).
//
// The app is told every address in the form addresses had before frames (legacy.ts `legacyPathOf`), its sandbox named
// as `?sandbox=`: every installed app parses `/agents/<id>` to open a conversation natively and reads `?sandbox=` to hand
// over that sandbox's session before it shows a path again. The page reads either form, so the app's own paths land.

const SIGN_IN = topPath(`login`);

/** What the hand-off reads of a route: a guard's and one the router resolved alike. */
export type NativeRoute = Pick<RouteLocationNormalized, `path` | `query` | `fullPath`>;

// What arrives unchecked, from an address or from Kotlin: a word, or vue-router's own history entry.
const WordSchema = z.string().min(1);
const HistoryEntrySchema = z.object({ position: z.number() });

const focused = (query: LocationQuery): string | undefined => WordSchema.safeParse(query[`focus`]).data;

// What a route shows, read off its address in either form (links.ts `linkOf`), and the sandbox that address names: its
// frame's (`/s/<sandbox>/…`, `/home/<sandbox>/…`), or an old address's `?sandbox=`.
const shownBy = (to: NativeRoute): { readonly link: PageLink; readonly sandbox: string | undefined } | undefined => {
    const link = linkOf(to.fullPath);
    if (link === undefined) {
        return undefined;
    }
    const framed = parseAppPath(to.path)?.frame;
    if (framed === undefined) {
        return { link, sandbox: legacySandbox(to.fullPath) };
    }
    return { link, sandbox: framed.sandbox === undefined ? undefined : sandboxOfAddress(framed.sandbox) };
};

// A conversation's own screen as the app's bridge reads it, `/agents/<id>` (the id escaped), in the sandbox named.
const nativeChatPath = (conversationId: string, sandbox: string | undefined): string => legacyPathOf(page.agent(conversationId), sandbox);

/** A screen the app draws itself: a path as it reads one, or the chat, whose open conversation only the guard can read. */
export type NativeScreen = { readonly kind: `open`; readonly path: string } | { readonly kind: `chat`; readonly sandbox: string | undefined };

/**
 * The screen the app draws for a route, undefined for a route this page shows. A conversation is always its own screen,
 * however the route named it: `?conversation=`, the board's or the chat's `?focus=`. The chat alone is the conversation
 * it has open. The board and the menu keep their query, and the sign-in pages their whole address. Three pages under an
 * agent stay here, since the app shows them in this page: its Changes alone (`view=changes`, AgentDetail), its chat as
 * this page draws it (`view=whole`), which the app opens for what it cannot draw itself (a private conversation's gate, an
 * ask of a kind it has never heard of), and one page it showed, full screen (the agent's pages, ChatPageScreen).
 */
export const nativeScreen = (to: NativeRoute): NativeScreen | undefined => {
    const shown = shownBy(to);
    const name = shown?.link.page;
    const named = linkedConversation(to.query) ?? (name === `chat` || name === `agents` ? focused(to.query) : undefined);
    if (named !== undefined) {
        return { kind: `open`, path: nativeChatPath(named, shown?.sandbox) };
    }
    if (to.path === SIGN_IN || to.path.startsWith(`${SIGN_IN}/`)) {
        return { kind: `open`, path: to.fullPath };
    }
    if (shown === undefined) {
        return undefined;
    }
    if (name === `chat`) {
        return { kind: `chat`, sandbox: shown.sandbox };
    }
    const drawn = name === `agents` || name === `menu` || (name === `agent` && to.query[AGENT_VIEW] !== CHANGES_VIEW && to.query[AGENT_VIEW] !== WHOLE_VIEW);
    return drawn ? { kind: `open`, path: legacyPathOf(shown.link, shown.sandbox) } : undefined;
};

/**
 * Where the page is, as the app is told after each navigation (`routed`) and shows again later: a page of a sandbox in
 * the form the app reads, its sandbox named; any other address as it is.
 */
export const nativeRoutedPath = (to: NativeRoute): string => {
    const shown = shownBy(to);
    return shown === undefined ? to.fullPath : legacyPathOf(shown.link, shown.sandbox);
};

/** The route without the app's own address keys, which the page has read and remembered; undefined when the app did not
 *  write it. Only beside `embed` or `look` are the others the app's: elsewhere `?phone=` is a sign-in link's. */
export const withoutEmbedQuery = (to: Pick<RouteLocationNormalized, `path` | `query` | `hash`>): RouteLocationRaw | undefined => {
    if (!(EMBED_QUERY in to.query) && !(LOOK_QUERY in to.query)) {
        return undefined;
    }
    const {
        [EMBED_QUERY]: _embed,
        [LOOK_QUERY]: _look,
        [PHONE_QUERY]: _phone,
        [ASK_QUERY]: _ask,
        [BACK_QUERY]: _back,
        [BAR_QUERY]: _bar,
        [PASTE_QUERY]: _paste,
        [SHARE_QUERY]: _share,
        [SETTINGS_QUERY]: _settings,
        [CALLS_QUERY]: _calls,
        [BOARD_QUERY]: _board,
        [SHELL_QUERY]: _shell,
        ...query
    } = to.query;
    return { path: to.path, query, hash: to.hash, replace: true };
};

/** What the page answers the app with (`window.intenticEmbed`); every argument arrives unchecked from Kotlin. */
export interface IntenticEmbed {
    /** One step back through this page's history, a sheet's own entry included; false when there is none. */
    back(): boolean;
    /** Shows a route in this page without a reload; false for a path it refuses or a screen the app draws. */
    open(path: string): boolean;
    /** Wears one of the five looks over the reader's own choice, without storing it; false for a look it does not know. */
    setLook(look: string): boolean;
    /** Whether the app's own bar stands over the page from here on, its way back and the page's name on it. */
    setBar(up: boolean): void;
    /** Keeps a daemon session the app already holds for a sandbox, so this page needs no sign-in of its own there. */
    adoptSession(sandboxId: string, session: DaemonSession): boolean;
    /** Hangs up the live call this page holds; false when it holds none. */
    hangUp(): boolean;
    /** Runs a press on one of the board's cards told of (nativeCards.ts), on a row of it when one is named; false for one gone since. */
    pressCard(card: string, press: string, row?: string): boolean;
    /** The rows of an agent's menu the app does not draw itself (native/nativeMenu.ts), pressed as a card's are. */
    menu(agent: string): readonly NativeMenuRow[];
    /** Looks for the earlier chats no card stands for; the answer comes as the `earlier` message. */
    search(query: string, matchCase: boolean): void;
    /** The app's board came into sight: its cards are told again as of now, whose times this page stopped keeping out of sight. */
    tellCards(): void;
    /** Runs a press on what the app's own frame was told of (NativeShellFeed.vue); false for one gone since. */
    pressShell(id: string): boolean;
    /** The app's own frame came into sight: what this page stopped asking for out of sight is asked again. */
    tellShell(): void;
}

declare global {
    interface Window {
        intenticEmbed?: IntenticEmbed;
    }
}

export interface NativeAppHost {
    /** Shows a path the way a link arriving would, a `?sandbox=` in it choosing that sandbox (index.ts `openInPage`). */
    readonly show: (path: string) => Promise<void>;
    /** The conversation the chat has open, which `/chat` means. */
    readonly activeConversation: () => Promise<string>;
    /** Whether this page holds a chat not sent yet that is more than its words (a look at another's work), which the app cannot draw. */
    readonly draftedHere?: (conversationId: string) => Promise<boolean>;
    /** Stores a daemon session for a sandbox (sandboxSession.ts `adoptSession`). */
    readonly adoptSession: (sandboxId: string, session: DaemonSession) => void;
    /** Where this page stands in the tab's history: vue-router's `position`, which a sheet's own entry carries too. */
    readonly position?: () => number | undefined;
    /** One step back through the tab's history, the one a sheet listens for. */
    readonly stepBack?: () => void;
}

const historyPosition = (): number | undefined => HistoryEntrySchema.safeParse(globalThis.history?.state).data?.position;

// Both halves of a look at once, as the Theme row stores them, but worn rather than stored.
const wear = (look: NativeLook): void => {
    useSkin().handLook(look);
};

// The phone's language and text size, as the app's own screens wear them: read as if nothing were stored here for either
// (index.html reads them the same before the first frame), so a choice made on another device never reaches one half of
// the app alone.
const wearPhone = (): void => {
    for (const key of PHONE_KEYS) {
        receivePreferenceChange({ key, raw: null });
    }
};

// A field that saves as it is left (a name being renamed, a cap) is left here too: the phone's Back takes the page away
// with the caret still in it, and what was typed went with the page.
const leaveField = (): void => {
    const { activeElement } = globalThis.document;
    if (activeElement instanceof HTMLElement) {
        activeElement.blur();
    }
};

/** Installs the hand-off, the back the app asks for, and the look it wears; nothing at all outside the app. */
export const installNativeApp = (router: Router, host: NativeAppHost): void => {
    if (!embedded()) {
        return;
    }
    const position = host.position ?? historyPosition;
    const stepBack = host.stepBack ?? (() => globalThis.history.back());
    // The entry the app opened this page on: back never goes below it, since what lies under it is the app's.
    let root = position();
    // Between the app asking for a route and the page having shown it, every entry the page lands on is the app's.
    let opening = 0;
    const canGoBack = (): boolean => {
        const at = position();
        return at !== undefined && root !== undefined && at > root;
    };
    const bar = installNativeBar();

    // Every way back a page draws is `router.back()`, and history does not know which entries are the app's.
    const plainBack = router.back;
    router.back = () => {
        if (canGoBack() || !nativeTakesBack() || !tellNative({ kind: `back` })) {
            plainBack();
        }
    };

    const look = nativeLook();
    if (look !== undefined) {
        wear(look);
    }
    wearPhone();
    // Another language picked for the app, or for the phone, while this page stays warm.
    globalThis.window.addEventListener(`languagechange`, wearPhone);

    router.beforeEach(async (to) => {
        const clean = withoutEmbedQuery(to);
        if (clean !== undefined) {
            return clean;
        }
        const screen = nativeScreen(to);
        if (screen === undefined) {
            return true;
        }
        const drafted = linkOf(to.fullPath)?.page === `agent` ? to.params[`id`] : undefined;
        if (typeof drafted === `string` && (await host.draftedHere?.(drafted)) === true) {
            return { path: to.path, query: { ...to.query, [AGENT_VIEW]: WHOLE_VIEW }, hash: to.hash, replace: true };
        }
        const path = screen.kind === `chat` ? nativeChatPath(await host.activeConversation(), screen.sandbox) : screen.path;
        // An app that cannot hear it leaves the page to go there itself, as a browser would.
        return !tellNative({ kind: `open`, path });
    });

    let said: { readonly kind: `routed`; readonly path: string; readonly title: string; readonly canGoBack: boolean } | undefined;
    router.afterEach((to, _from, failure) => {
        root = opening > 0 ? position() : (root ?? position());
        if (failure === undefined) {
            said = { kind: `routed`, path: nativeRoutedPath(to), title: to.meta.title?.() ?? ``, canGoBack: canGoBack() };
            tellNative(nativeTakesBack() ? { ...said, later: true } : said);
            void tellWhenDrawn();
            bar.settled();
        }
    });

    // An open sheet is a step back no route tells of. The app asks for a step only where it was told there is one, so
    // with a sheet up over the page it opened, back left the whole screen (2026-12-26, on the phone).
    watch(overlayEntries, async () => {
        await overlayBackSettled();
        if (said !== undefined && said.canGoBack !== canGoBack()) {
            said = { ...said, canGoBack: canGoBack() };
            tellNative(said);
        }
    });

    globalThis.window.intenticEmbed = {
        back: () => {
            leaveField();
            if (!canGoBack()) {
                return false;
            }
            stepBack();
            return true;
        },
        open: (asked) => {
            const path = WordSchema.safeParse(asked).data;
            if (path === undefined || returnPath(path) !== path || nativeScreen(router.resolve(path)) !== undefined) {
                return false;
            }
            opening += 1;
            // Left with a file's menu open and asked for another file, the page kept the first one's menu over it. Nor is
            // anything asked: the app covers the page until the other one is drawn, and back has asked by now.
            leaveField();
            leaveUnasked();
            closeOverlays();
            void host.show(path).finally(() => {
                opening -= 1;
                root = position();
            });
            return true;
        },
        setBar: setNativeBar,
        setLook: (asked) => {
            const named = nativeLookOf(WordSchema.safeParse(asked).data);
            if (named === undefined) {
                return false;
            }
            wear(named);
            rememberLook(named);
            return true;
        },
        adoptSession: (asked, session) => {
            const sandboxId = WordSchema.safeParse(asked).data;
            const parsed = DaemonSessionSchema.safeParse(session).data;
            if (sandboxId === undefined || parsed === undefined || parsed.expiresAt <= Date.now()) {
                return false;
            }
            host.adoptSession(sandboxId, parsed);
            return true;
        },
        hangUp: nativeHungUp,
        pressCard: (card, press, row) => nativeCardPressed(card, press, row),
        menu: (agent) => nativeMenu(String(agent)),
        search: (query, matchCase) => askEarlier(String(query), matchCase === true),
        tellCards: tellCardsAgain,
        pressShell: nativeShellPressed,
        tellShell: tellShellAgain,
    };
};
