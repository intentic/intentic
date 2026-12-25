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
const EMBED_NATIVE = `native`;
const PHONE_PAIR = `pair`;
const ASK_SHEET = `sheet`;
// This tab's session storage: it outlives a reload and every in-app navigation that drops the query, and dies with the
// WebView. Never localStorage: a browser on the same origin must not wake up as the app's.
const EMBED_KEY = `intentic.embed`;
const LOOK_KEY = `intentic.embed.look`;
const PHONE_KEY = `intentic.embed.phone`;
const ASK_KEY = `intentic.embed.ask`;
/** The tab's keys, which a self-heal's wipe keeps (selfHeal.ts). */
export const EMBED_TAB_KEYS: readonly string[] = [EMBED_KEY, LOOK_KEY, PHONE_KEY, ASK_KEY];

/** The looks the app can hand over: Settings ▸ Appearance's four (skins/themeRow.ts). */
export const NATIVE_LOOKS = [`system`, `light`, `dark`, `silver`] as const;
export type NativeLook = (typeof NATIVE_LOOKS)[number];

/** A look by name, as an address, the tab or the app spells it; undefined for any other word. `sanctum` is how app builds
 *  and tabs from before 2026-12-03 spell Dark, which it has been since. */
export const nativeLookOf = (value: string | null | undefined): NativeLook | undefined =>
    value === `sanctum` ? `dark` : NATIVE_LOOKS.find((look) => look === value);

/** What this page tells the app. Through `postMessage` it is this object as JSON; through methods, `kind` is the method. */
export type NativeMessage =
    | { readonly kind: `open`; readonly path: string }
    | { readonly kind: `signOut` }
    | { readonly kind: `setLook`; readonly look: NativeLook }
    | { readonly kind: `routed`; readonly path: string; readonly title: string; readonly canGoBack: boolean }
    // Words a page offered for a conversation's composer (`intentic.send` on a page shown full screen): the app opens that
    // conversation with them after whatever is written there, never sent.
    | { readonly kind: `compose`; readonly conversationId: string; readonly text: string }
    // Words for a conversation that does not exist yet: the app's New agent sheet opens with them in its box, never sent.
    // Only to an app that takes them (`nativeAsks`); an older build drops a message it does not know.
    | { readonly kind: `ask`; readonly text: string };

/** The app's object, as either injection presents it. Every member is optional: this page ships ahead of app builds. */
export interface IntenticNative {
    open?(path: string): void;
    signOut?(): void;
    look?(): string;
    setLook?(look: string): void;
    routed?(path: string, title: string, canGoBack: boolean): void;
    compose?(conversationId: string, text: string): void;
    ask?(text: string): void;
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
 * (`&newagent=sheet`).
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
    if (!on) {
        write(LOOK_KEY, undefined);
        write(PHONE_KEY, undefined);
        write(ASK_KEY, undefined);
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
    return on;
};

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
