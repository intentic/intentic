import type { FreshKind } from "@intentic/sandbox-contract/schemas/agent";
import { lookName, type ThemeRow } from "../../skins/themeRow";
import { removeStoredValue, storedValue, storeValue } from "../storage/browserStorage";

// Android's warm WebView uses ?embed=native (&look=...) for non-native screens; hide web navigation and hand native routes back.
// Without the flag this bridge is inactive. Native -> page uses main-frame window.intenticEmbed; page -> native uses intenticNative.
// Prefer origin-scoped WebViewCompat postMessage JSON over addJavascriptInterface, which exposes methods to every frame, including sandbox apps.

export const EMBED_QUERY = `embed`;
export const LOOK_QUERY = `look`;
// `&phone=pair`: an app build that carries the phone's side of a sandbox itself (_devices/android/device), so a phone
// card's Connect pairs this very phone in the app instead of sending the person to install another one.
export const PHONE_QUERY = `phone`;
// `&newagent=sheet`: an app build whose New agent sheet takes words from a page (the `ask` message below).
export const ASK_QUERY = `newagent`;
// `&back=app`: an app build that answers a page's own way back where the page has none left (the `back` message), and
// names the bar it draws over the page by what the page says of its head (`head`).
export const BACK_QUERY = `back`;
// `&bar=1`: the app draws a bar over the page now, with its way back and the page's name (nativeBar.ts).
export const BAR_QUERY = `bar`;
// `&paste=app`: an app build that pastes into the page's focused field when asked (the `paste` message).
export const PASTE_QUERY = `paste`;
// `&share=app`: an app build that opens the phone's share sheet on a link a page hands it (the `share` message).
export const SHARE_QUERY = `share`;
// `&settings=notifications,language`: what an app build changes on the phone when a page asks: its notifications (the
// `notifications` message), and the language it wears (`setLanguage`), where Android keeps one for each app.
export const SETTINGS_QUERY = `settings`;
// `&board=cards`: an app build whose board draws the cards this page tells it of (the `board` message): what the web's board
// holds beside its agents.
export const BOARD_QUERY = `board`;
// `&calls=app`: an app build that keeps a live call going with its screen off or another app in front (the `call` message).
export const CALLS_QUERY = `calls`;
// `&shell=app`: an app build whose own frame says what this page tells of the web's (the `shell` message), and which rings
// for an agent's alert itself.
export const SHELL_QUERY = `shell`;
const EMBED_NATIVE = `native`;
const PHONE_PAIR = `pair`;
const ASK_SHEET = `sheet`;
const BACK_APP = `app`;
const PASTE_APP = `app`;
const SHARE_APP = `app`;
const CALLS_APP = `app`;
const BOARD_CARDS = `cards`;
const SHELL_APP = `app`;
const BAR_UP = `1`;
// This tab's session storage: it outlives a reload and every in-app navigation that drops the query, and dies with the
// WebView. Never localStorage: a browser on the same origin must not wake up as the app's.
const EMBED_KEY = `intentic.embed`;
const LOOK_KEY = `intentic.embed.look`;
const PHONE_KEY = `intentic.embed.phone`;
const ASK_KEY = `intentic.embed.ask`;
const BACK_KEY = `intentic.embed.back`;
const BAR_KEY = `intentic.embed.bar`;
const PASTE_KEY = `intentic.embed.paste`;
const SHARE_KEY = `intentic.embed.share`;
const SETTINGS_KEY = `intentic.embed.settings`;
const CALLS_KEY = `intentic.embed.calls`;
const BOARD_KEY = `intentic.embed.board`;
const SHELL_KEY = `intentic.embed.shell`;
/** The tab's keys, which a self-heal's wipe keeps (selfHeal.ts). */
export const EMBED_TAB_KEYS: readonly string[] = [
    EMBED_KEY,
    LOOK_KEY,
    PHONE_KEY,
    ASK_KEY,
    BACK_KEY,
    BAR_KEY,
    PASTE_KEY,
    SHARE_KEY,
    SETTINGS_KEY,
    CALLS_KEY,
    BOARD_KEY,
    SHELL_KEY,
];

export type NativeLook = ThemeRow;
export const nativeLookOf = lookName;

/** A place a view adds to the open sandbox, as the app's More lists it (shell/rail/phone/nativeSections.ts). */
export interface NativeSection {
    /** Its page below the frame, `/ext/inbox`: the app adds the sandbox, as to every page it opens. */
    readonly path: string;
    readonly label: string;
    /** Its icon's drawing, paths on a 24-unit box: the app has no copy of the icon an extension names. */
    readonly glyph?: { readonly outline: string; readonly solid?: string };
    readonly count?: number;
    readonly tone?: `warning` | `danger`;
    /** What the count is of, or what runs there now, for a screen reader. */
    readonly says?: string;
}

/** A drawing at a card's or a row's head: an icon's paths on a 24-unit box, or a brand's, filled. */
export interface NativeMark {
    readonly glyph?: { readonly outline: string; readonly solid?: string };
    readonly tone?: `primary` | `success` | `warning` | `danger`;
    readonly spin?: true;
}

/** A press on a card or one of its rows; the app answers with its id (`intenticEmbed.pressCard`). */
export interface NativePress {
    readonly id: string;
    readonly label: string;
    /** The one press a card is for; the rest stand quiet beside it. */
    readonly main?: true;
    readonly danger?: true;
    /** It leads to the card's own page rather than doing something here. */
    readonly opens?: true;
    /** The page it leads to instead, where that is not the card's own. */
    readonly path?: string;
    /** What the app asks before it presses, for one a thumb scrolling the board should not set off by itself. */
    readonly asks?: { readonly title: string; readonly words: string };
}

/** One of the things a card lists. */
export interface NativeCardRow {
    readonly id: string;
    readonly title: string;
    /** Drawn in place of its title, as an agent's short title is: what it is about strong, what about it quiet. */
    readonly short?: { readonly subject: string; readonly detail?: string };
    readonly mark?: NativeMark;
    /** The line under its title, or after it on a draft's. */
    readonly says?: string;
    /** Words of its own under that: a step left, a question's note. */
    readonly note?: string;
    /** At the line's end: when it goes, or how old it is. */
    readonly end?: string;
    /** Its page, as `NativeCard.path` is the card's. */
    readonly path?: string;
    readonly presses?: readonly NativePress[];
    readonly busy?: true;
    readonly failure?: string;
}

/** A card of the board that is no agent's, as the app draws it (features/agents/board/native/nativeCards.ts). */
export interface NativeCard {
    readonly id: string;
    readonly lane: `attention` | `active` | `finished`;
    /** Over the lane's agents, under them, or in Up next with the agents whose hour is set. */
    readonly at: `over` | `under` | `next`;
    /** It stands behind one press, with the rest of its pile. */
    readonly pile?: string;
    readonly mark: NativeMark;
    readonly title: string;
    readonly end?: string;
    /** `end` is why it waits on the reader, or that it failed: said as a lit tag in this tone (`StatusBadge`'s `loud`). */
    readonly loud?: `warning` | `danger`;
    readonly says?: string;
    readonly note?: string;
    readonly rows?: readonly NativeCardRow[];
    /** How many of the rows stand at rest; every one when absent. */
    readonly rest?: number;
    /** How many there are beyond the rows told. */
    readonly beyond?: number;
    readonly presses?: readonly NativePress[];
    /** Its page below the frame, as a section's: the app adds the sandbox. None for a card with nothing to open. */
    readonly path?: string;
    readonly busy?: true;
    readonly failure?: string;
}

/**
 * What the web's card of an agent says that the app does not read of an agent itself (native/agentFace.ts). The app draws it
 * on its own card of that agent, its presses answered as a card's are, under the card id `agent:<id>` (`faceOf`).
 */
export interface NativeFace {
    readonly agent: string;
    /** What it goes by where that is not its own title: its extension's job, or that it is private to somebody else. */
    readonly title?: string;
    /** Whose it is, what it runs on and where, in one line. */
    readonly facts?: string;
    /** What vouches for its work, in its corner; `says` is what each means in words. */
    readonly marks?: readonly (NativeMark & { readonly count?: string; readonly says: string })[];
    readonly rows?: readonly NativeCardRow[];
    readonly presses?: readonly NativePress[];
    /** An agent it started has ended since the reader last opened this card: the word for its corner, where it has none of its own. */
    readonly news?: string;
    /** What rides under it that is no agent with a card: a workflow run, an agent yet to start, one its own runtime runs. */
    readonly tray?: readonly NativeCardRow[];
    /** What its own row under another card says beside its title: what it runs on, when it goes again, that its ending is news. */
    readonly rides?: { readonly says?: string; readonly end?: string; readonly news?: true };
    /** How its last turn ended is behind it (`cardMoved`): the app's own word for that goes. */
    readonly past?: true;
    /** The page it opens on where the app's own conversation cannot show it. */
    readonly path?: string;
    readonly busy?: true;
    readonly failure?: string;
}

/** How a place of the app's dock stands, as the web's tile for it wears its badge (shell/rail/phone/nativeShell.ts). */
export interface NativeTile {
    readonly count?: number;
    /** In place of a number, for what has no size: an icon's drawing. */
    readonly glyph?: { readonly outline: string; readonly solid?: string };
    /** That drawing is a plate of its own. */
    readonly bare?: true;
    readonly tone?: `neutral` | `warning` | `danger`;
    /** Work goes on behind it. */
    readonly turns?: true;
    /** What the badge is of, for a screen reader. */
    readonly says?: string;
}

/** One thing the sandbox needs from its reader, or that is only worth knowing. */
export interface NativeNeed {
    readonly glyph: { readonly outline: string; readonly solid?: string };
    readonly tone?: `warning`;
    readonly says: string;
    /** The page that resolves it, as `NativeCard.path`. */
    readonly path: string;
    readonly owed?: true;
    /** The press that answers it from here, what it costs, and how the last one went. */
    readonly press?: NativePress;
    readonly pressSays?: string;
    readonly busy?: true;
    readonly failure?: string;
}

/**
 * A row of an agent's menu that the app does not draw itself (native/nativeMenu.ts), told as the app opens that menu
 * (`intenticEmbed.menu`) and pressed as a card's press is, under the card id `menu:<id>`.
 */
export interface NativeMenuRow {
    readonly id: string;
    readonly label: string;
    readonly hint?: string;
    readonly mark?: NativeMark;
    /** It is on, and pressing takes it back. */
    readonly checked?: true;
    /** The page it leads to, where the press is finished there. */
    readonly path?: string;
    /** Words for a new agent: the app's own sheet opens with them in its box. */
    readonly ask?: string;
    /** That new agent begins on this one's work as it stands (`FreshOfSchema`), a check of it once its turn ends where that still goes. */
    readonly fresh?: { readonly kind: FreshKind; readonly afterTurn?: true; readonly actsAs?: string };
    /** What the app says once it is pressed. */
    readonly done?: string;
}

/** Somebody whose cards the board can be narrowed to, by the name its choice wears (`ownerSegments`, boardScope.ts). */
export interface NativeOwner {
    readonly email: string;
    readonly label: string;
}

/** A task a first run can press (models/starters/starters.ts): its words go in a new agent's box, never sent. */
export interface NativeStarter {
    readonly label: string;
    readonly prompt: string;
}

/** Somebody else on the sandbox now, their face drawn from their initials. */
export interface NativePerson {
    readonly name: string;
    readonly initials: string;
    readonly hue: number;
    readonly says: string;
    readonly idle?: true;
}

/** The sandbox hears or sees one of the reader's computers now. */
export interface NativeSensing {
    readonly title: string;
    readonly what: string;
    /** Stop, where this page can end it. */
    readonly press?: NativePress;
    readonly busy?: true;
    readonly failure?: string;
}

/** A first run's checklist: its page, how far it is, and the press that brings it back first where it was put away. */
export interface NativeStart {
    readonly label: string;
    readonly says?: string;
    readonly path: string;
    readonly press?: string;
}

/** What this page's own frame says around a sandbox, for the app's to say alike (shell/rail/phone/NativeShellFeed.vue). */
export interface NativeShell {
    readonly workspace?: NativeTile | undefined;
    readonly run?: NativeTile | undefined;
    readonly connections?: NativeTile | undefined;
    /** Absent until read. */
    readonly needs?: readonly NativeNeed[] | undefined;
    readonly here: readonly NativePerson[];
    readonly sensing?: NativeSensing | undefined;
    /** The page of the phone the reader carries for somebody else. */
    readonly phones?: string | undefined;
    readonly start?: NativeStart | undefined;
    /** The other sandboxes that sleep, and of those the ones nothing can start now, their computer being off. */
    readonly asleep: readonly string[];
    readonly away: readonly string[];
    /** The reader lets an agent's alert ring. */
    readonly rings: boolean;
}

/** What this page tells the app. Through `postMessage` it is this object as JSON; through methods, `kind` is the method. */
export type NativeMessage =
    | { readonly kind: `open`; readonly path: string }
    | { readonly kind: `signOut` }
    | { readonly kind: `setLook`; readonly look: NativeLook }
    // `later`: the screen it leads to is not drawn yet, and `drawn` below follows when it is.
    | { readonly kind: `routed`; readonly path: string; readonly title: string; readonly canGoBack: boolean; readonly later?: true }
    // Words a page offered for a conversation's composer (`intentic.send` on a page shown full screen): the app opens that
    // conversation with them after whatever is written there, never sent.
    | { readonly kind: `compose`; readonly conversationId: string; readonly text: string }
    // Words for a conversation that does not exist yet: the app's New agent sheet opens with them in its box, never sent.
    // Only to an app that takes them (`nativeAsks`); an older build drops a message it does not know.
    | { readonly kind: `ask`; readonly text: string }
    // A way back pressed on the page where the page has no step of its own left: the app goes back from the screen that
    // shows it, as its own bar would. Only to an app that answers it (`nativeTakesBack`).
    | { readonly kind: `back` }
    // The screen the last `routed` led to is drawn, which that one said would follow (lib/windows/nativeDrawn.ts): the app's
    // cover over the page comes down.
    | { readonly kind: `drawn` }
    // The page's head, for the bar the app draws over it (nativeBar.ts): the name it wears, empty for none, and `own` for
    // a screen that draws a whole bar itself, way back included, whose app bar goes.
    | { readonly kind: `head`; readonly title: string; readonly own: boolean }
    // Paste pressed on the page: a WebView refuses a page the clipboard, so the app presses the keys for it, and the field
    // with the focus hears a paste like any other. Only to an app that does (`nativePastes`).
    | { readonly kind: `paste` }
    // A link to send on: a WebView has no `navigator.share`, so the app opens the phone's share sheet with it. `title` names
    // what it is of, empty for nothing. Only to an app that does (`nativeShares`).
    | { readonly kind: `share`; readonly url: string; readonly title: string }
    // Whether this phone shows the app's notifications, pressed on the page: Android's to ask or to open its settings for.
    // Only to an app that does (`nativeSetsNotifications`).
    | { readonly kind: `notifications` }
    // The language picked on the page, for the app's own screens and its pages alike. Only to an app that wears one
    // (`nativeSetsLanguage`).
    | { readonly kind: `setLanguage`; readonly language: string }
    // A live call the page holds, said as it begins and again as its camera goes on or off, and that it is over
    // (nativeCall.ts). Only to an app that keeps one going (`nativeKeepsCalls`).
    | { readonly kind: `call`; readonly name: string; readonly video: boolean }
    | { readonly kind: `callEnded` }
    // The places views add to this sandbox, the rail's own list, said when it is known and again as it or a count moves.
    | { readonly kind: `sections`; readonly sandbox: string; readonly sections: readonly NativeSection[] }
    // What the board holds beside its agents, the whole of it each time: its cards in the order they are drawn, how many the
    // Agents tile counts for them, and the conversations a card stands for, which take none of their own; and what the web's
    // cards of the agents say beyond the app's; on a first run the tasks to start with, and who else holds a card. Only to an app that draws them
    // (`nativeDrawsCards`).
    | {
          readonly kind: `board`;
          readonly sandbox: string;
          readonly cards: readonly NativeCard[];
          readonly count: number;
          readonly stands: readonly string[];
          readonly faces: readonly NativeFace[];
          readonly starters?: readonly NativeStarter[];
          readonly owners?: readonly NativeOwner[];
      }
    // The earlier chats no card stands for that hold the words the app's search asked for (`intenticEmbed.search`), as one
    // card under what it found itself; none where there are none.
    | { readonly kind: `earlier`; readonly sandbox: string; readonly query: string; readonly card?: NativeCard }
    // What the web's own frame says around this sandbox, the whole of it each time. Only to an app that says it
    // (`nativeSaysShell`).
    | { readonly kind: `shell`; readonly sandbox: string; readonly shell: NativeShell };

/** The app's object, as either injection presents it. Every member is optional: this page ships ahead of app builds. */
export interface IntenticNative {
    open?(path: string): void;
    signOut?(): void;
    look?(): string;
    setLook?(look: string): void;
    routed?(path: string, title: string, canGoBack: boolean): void;
    compose?(conversationId: string, text: string): void;
    ask?(text: string): void;
    back?(): void;
    drawn?(): void;
    head?(title: string, own: boolean): void;
    paste?(): void;
    share?(url: string, title: string): void;
    notifications?(): void;
    setLanguage?(language: string): void;
    call?(name: string, video: boolean): void;
    callEnded?(): void;
    sections?(sandbox: string, sections: readonly NativeSection[]): void;
    board?(sandbox: string, cards: readonly NativeCard[], count: number, stands: readonly string[], faces: readonly NativeFace[], starters?: readonly NativeStarter[], owners?: readonly NativeOwner[]): void;
    earlier?(sandbox: string, query: string, card?: NativeCard): void;
    shell?(sandbox: string, shell: NativeShell): void;
    postMessage?(message: string): void;
}

declare global {
    interface Window {
        intenticNative?: IntenticNative;
    }
}

// What the tab keeps, through the one door to browser storage (its session area: this tab's, surviving its reloads).
const read = (key: string): string | undefined => storedValue(key, `session`);
const write = (key: string, value: string | undefined): void => {
    if (value === undefined) {
        removeStoredValue(key, `session`);
    } else {
        storeValue(key, value, `session`);
    }
};

/**
 * Whether this page is the app's, read off its address and what this tab remembers: `?embed=native` turns it on and the
 * tab keeps it, any other `?embed=` turns it off and forgets it, and an address without one is whatever the tab
 * remembers. The look an address names (`&look=`) is kept beside it, for a reload whose address no longer says, and so
 * is what the app's build can do for a page: pair this phone itself (`&phone=pair`), take words for a new agent
 * (`&newagent=sheet`), take its way back (`&back=app`), paste for it (`&paste=app`), share a link for it (`&share=app`),
 * change the phone's settings for it (`&settings=`), keep its live calls going (`&calls=app`), draw the board's other cards
 * (`&board=cards`), say in its own frame what the web's says (`&shell=app`) and whether it draws a bar over it (`&bar=1`).
 */
export const readEmbed = (search: string): boolean => {
    const query = new URLSearchParams(search);
    const asked = query.get(EMBED_QUERY);
    const on = asked === null ? read(EMBED_KEY) === EMBED_NATIVE : asked === EMBED_NATIVE;
    if (asked !== null) {
        write(EMBED_KEY, on ? EMBED_NATIVE : undefined);
    }
    const look = nativeLookOf(query.get(LOOK_QUERY));
    const phone = query.get(PHONE_QUERY);
    const asks = query.get(ASK_QUERY);
    const back = query.get(BACK_QUERY);
    if (!on) {
        for (const key of EMBED_TAB_KEYS) {
            write(key, undefined);
        }
        return on;
    }
    if (look !== undefined) {
        write(LOOK_KEY, look);
    }
    if (phone !== null) {
        write(PHONE_KEY, phone === PHONE_PAIR ? PHONE_PAIR : undefined);
    }
    if (asks !== null) {
        write(ASK_KEY, asks === ASK_SHEET ? ASK_SHEET : undefined);
    }
    if (back !== null && asked !== null) {
        write(BACK_KEY, back === BACK_APP ? BACK_APP : undefined);
    }
    // Said on every load the app starts: one that names no bar has none. A reload keeps what the app last said.
    if (asked !== null) {
        write(PASTE_KEY, query.get(PASTE_QUERY) === PASTE_APP ? PASTE_APP : undefined);
        write(SHARE_KEY, query.get(SHARE_QUERY) === SHARE_APP ? SHARE_APP : undefined);
        write(SETTINGS_KEY, query.get(SETTINGS_QUERY) ?? undefined);
        write(CALLS_KEY, query.get(CALLS_QUERY) === CALLS_APP ? CALLS_APP : undefined);
        write(BOARD_KEY, query.get(BOARD_QUERY) === BOARD_CARDS ? BOARD_CARDS : undefined);
        write(SHELL_KEY, query.get(SHELL_QUERY) === SHELL_APP ? SHELL_APP : undefined);
        rememberBar(query.get(BAR_QUERY) === BAR_UP);
    }
    return on;
};

/** Keeps whether the app draws a bar over the page, so a reload stands under it too. */
export const rememberBar = (up: boolean): void => write(BAR_KEY, up ? BAR_UP : undefined);

// Read once per page, from the address it was loaded at, before the router drops the query.
let mode: boolean | undefined;

/** Whether this page is in the Android app's WebView. */
export const embedded = (): boolean => (mode ??= readEmbed(globalThis.location?.search ?? ``));

/**
 * Whether this page may sell a hosted plan. Not in the Android app: Google Play takes payment for a digital service only
 * through its own billing, which the app does not have, so there no page offers a plan or leads to one. A plan bought in
 * a browser works in the app all the same.
 */
export const sellsPlans = (): boolean => !embedded();

/**
 * Whether the app this page is in pairs this phone itself: a phone card's Connect then opens its pairing screen (the
 * app catches the pairing link), and there is no other app to get. False in a browser and in app builds before it.
 */
export const nativePairsPhone = (): boolean => embedded() && read(PHONE_KEY) === PHONE_PAIR;

/** Whether the app this page is in opens its New agent sheet on words a page hands it (the `ask` message). */
export const nativeAsks = (): boolean => embedded() && read(ASK_KEY) === ASK_SHEET;

/** Whether the app this page is in takes a page's way back where the page has none left (the `back` message). */
export const nativeTakesBack = (): boolean => embedded() && read(BACK_KEY) === BACK_APP;

/** Whether the app this page is in pastes into the field with the focus when asked (the `paste` message). */
export const nativePastes = (): boolean => embedded() && read(PASTE_KEY) === PASTE_APP;

/** Whether the app this page is in opens the phone's share sheet on a link (the `share` message). */
export const nativeShares = (): boolean => embedded() && read(SHARE_KEY) === SHARE_APP;

const changes = (setting: string): boolean => embedded() && (read(SETTINGS_KEY)?.split(`,`).includes(setting) ?? false);

/** Whether the app this page is in changes, when asked, whether the phone shows its notifications (the `notifications` message). */
export const nativeSetsNotifications = (): boolean => changes(`notifications`);

/** Whether the app this page is in wears a language picked on a page (the `setLanguage` message). */
export const nativeSetsLanguage = (): boolean => changes(`language`);

/** Whether the app this page is in keeps a live call going out of sight (the `call` message). */
export const nativeKeepsCalls = (): boolean => embedded() && read(CALLS_KEY) === CALLS_APP;

/** Whether the board of the app this page is in draws the cards that are no agent's (the `board` message). */
export const nativeDrawsCards = (): boolean => embedded() && read(BOARD_KEY) === BOARD_CARDS;

/** Whether the app this page is in says in its own frame what the web's says (the `shell` message), and rings for alerts itself. */
export const nativeSaysShell = (): boolean => embedded() && read(SHELL_KEY) === SHELL_APP;

/** Whether the app drew a bar over this page when it last said (nativeBar.ts keeps what it says from then on). */
export const nativeBarKept = (): boolean => embedded() && read(BAR_KEY) === BAR_UP;

/**
 * A download's address as the app saves it: in the app, the name to save it under rides in the fragment, which no server
 * is sent. A WebView hands the app the address alone, before any answer names the file, and a sandbox's address is
 * another origin's, which the app otherwise shows in a browser tab. A browser gets the address as it is.
 */
export const downloadAddress = (url: string, name: string): string => (embedded() ? `${url}#save=${encodeURIComponent(name)}` : url);

const app = (): IntenticNative | undefined => (embedded() ? globalThis.window?.intenticNative : undefined);

/** The look the app wears: what its object says now, else the one it last named for this tab. Undefined outside it. */
export const nativeLook = (): NativeLook | undefined => {
    if (!embedded()) {
        return undefined;
    }
    try {
        const said = nativeLookOf(app()?.look?.());
        if (said !== undefined) {
            return said;
        }
    } catch (error) {
        console.warn(`[native] the app's look() threw:`, error);
    }
    return nativeLookOf(read(LOOK_KEY));
};

/** Keeps a look the app handed over later (`intenticEmbed.setLook`), so a reload opens in it too. */
export const rememberLook = (look: NativeLook): void => write(LOOK_KEY, look);

// One method per message, called on the app's object itself: an injected Java method refuses a detached call. False when
// the object has no such method, so the message goes as JSON instead.
const byMethod = (native: IntenticNative, message: NativeMessage): boolean => {
    switch (message.kind) {
        case `open`:
            native.open?.(message.path);
            return native.open !== undefined;
        case `signOut`:
            native.signOut?.();
            return native.signOut !== undefined;
        case `setLook`:
            native.setLook?.(message.look);
            return native.setLook !== undefined;
        case `routed`:
            native.routed?.(message.path, message.title, message.canGoBack);
            return native.routed !== undefined;
        case `compose`:
            native.compose?.(message.conversationId, message.text);
            return native.compose !== undefined;
        case `ask`:
            native.ask?.(message.text);
            return native.ask !== undefined;
        case `back`:
            native.back?.();
            return native.back !== undefined;
        case `drawn`:
            native.drawn?.();
            return native.drawn !== undefined;
        case `head`:
            native.head?.(message.title, message.own);
            return native.head !== undefined;
        case `paste`:
            native.paste?.();
            return native.paste !== undefined;
        case `share`:
            native.share?.(message.url, message.title);
            return native.share !== undefined;
        case `notifications`:
            native.notifications?.();
            return native.notifications !== undefined;
        case `setLanguage`:
            native.setLanguage?.(message.language);
            return native.setLanguage !== undefined;
        case `call`:
            native.call?.(message.name, message.video);
            return native.call !== undefined;
        case `callEnded`:
            native.callEnded?.();
            return native.callEnded !== undefined;
        case `sections`:
            native.sections?.(message.sandbox, message.sections);
            return native.sections !== undefined;
        case `board`:
            native.board?.(message.sandbox, message.cards, message.count, message.stands, message.faces, message.starters, message.owners);
            return native.board !== undefined;
        case `earlier`:
            native.earlier?.(message.sandbox, message.query, message.card);
            return native.earlier !== undefined;
        case `shell`:
            native.shell?.(message.sandbox, message.shell);
            return native.shell !== undefined;
    }
};

/** Tells the app; false outside it, or when it hears this message neither way, so the caller does what a browser does. */
export const tellNative = (message: NativeMessage): boolean => {
    const native = app();
    if (native === undefined) {
        return false;
    }
    try {
        if (byMethod(native, message)) {
            return true;
        }
        if (native.postMessage === undefined) {
            return false;
        }
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- the app's injected object takes the message alone; its origin rules are set where the app injects it.
        native.postMessage(JSON.stringify(message));
        return true;
    } catch (error) {
        console.warn(`[native] the app refused ${message.kind}:`, error);
        return false;
    }
};
