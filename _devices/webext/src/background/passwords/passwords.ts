import { serialLock } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { KEYRING_NATIVE_BROWSER_STATUS, type KeyringNativeResponse } from "@intentic/sandbox-contract/webext";
import { type BrowserSaving, browserSaving, quietBrowserSaving, restoreBrowserSaving } from "./browser-saving.js";
import { ALL_SITES } from "../messages.js";
import { NativeHostMissing, nativeHostFeatures, nativeRequest } from "./native.js";
import { followNudge, type NudgeFacts } from "./nudge.js";
import { sandboxOwnOrigin } from "../policy.js";
import { rememberSignInName, signInNameFor } from "./sign-in-steps.js";
import { owner } from "../site-grants.js";
import { store } from "../store.js";

// Passwords in the browser: optional all-sites access and a native host, separate from the agent's per-site grants.
// Saving is all or nothing: switched on (every sign-in typed here goes to Passwords on this computer, no per-password
// question) or off. Whether it is on is told to Passwords in every hello, to a host that keeps it (`capturing`,
// schemas/keyring-native.ts), at the browser's start and whenever it changes, so Passwords can say which browser saves.

const SCRIPT_ID = "intentic-passwords";
const EXCLUDE_INTENTIC = "*://*.intentic.dev/*";
const NATIVE = "nativeMessaging";

const INSTALL_APP = "Install the Intentic desktop app, then turn on remembering from browsers in Passwords.";

type PasswordsUiKind =
    | { readonly kind: "off"; readonly turnedOff: boolean }
    | { readonly kind: "missing-host"; readonly message: string }
    | { readonly kind: "remember-off" }
    | { readonly kind: "locked" }
    | { readonly kind: "on"; readonly version: string };

export type PasswordsUiStatus = PasswordsUiKind & {
    // Whether saving is switched on in this extension, whatever Passwords answered.
    readonly enabled: boolean;
    // The browser's own name, `Brave`, as the popup words its own "Save password?".
    readonly browser: string;
    readonly browserSaving: BrowserSaving;
};

export type EnableResult = { readonly ok: true; readonly notice?: string } | { readonly ok: false; readonly message: string };

const hasNative = async (): Promise<boolean> => await chrome.permissions.contains({ permissions: [NATIVE] });
const hasAllSites = async (): Promise<boolean> => await chrome.permissions.contains({ origins: [ALL_SITES] });

const registeredScript = async (): Promise<chrome.scripting.RegisteredContentScript | undefined> =>
    (
        await chrome.scripting
            .getRegisteredContentScripts({ ids: [SCRIPT_ID] })
            // Chrome throws for an id it never registered, which is the "none" this asks about
            .catch(() => [])
    ).find((script) => script.id === SCRIPT_ID);

const scriptRegistered = async (): Promise<boolean> => (await registeredScript()) !== undefined;

const sameStrings = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean => {
    const left = a ?? [];
    const right = b ?? [];
    return left.length === right.length && left.every((value, index) => value === right[index]);
};

const braveCache = new WeakMap<object, Promise<boolean>>();
const browserName = async (): Promise<string> => {
    const brave = navigator.brave;
    if (brave?.isBrave !== undefined) {
        let pending = braveCache.get(brave);
        if (pending === undefined) {
            pending = brave
                .isBrave()
                .then((yes) => yes === true)
                .catch(() => false);
            braveCache.set(brave, pending);
        }
        if (await pending) {
            return "Brave";
        }
    }
    const ua = navigator.userAgent;
    if (/Edg\//.test(ua)) {
        return "Edge";
    }
    return "Chrome";
};

export interface CaptureStatus {
    readonly capturing: boolean;
    readonly off: boolean;
    readonly extension: string;
}

/** How this browser stands, as a hello tells Passwords: saving, or not and whether the person turned it off. */
export const captureStatus = async (): Promise<CaptureStatus> => {
    const [on, all, registered, turnedOff] = await Promise.all([store.passwordsEnabled(), hasAllSites(), scriptRegistered(), store.passwordsTurnedOff()]);
    const capturing = on && all && registered;
    return { capturing, off: !capturing && turnedOff, extension: chrome.runtime.getManifest().version };
};

const knowsStatus = (): boolean => nativeHostFeatures()?.includes(KEYRING_NATIVE_BROWSER_STATUS) === true;

/**
 * A hello to Passwords on this computer. How this browser stands rides on it only to a host that said, on this port,
 * that it keeps it: a host from before (keyring 1.444) refuses a hello with any field it does not know. So the first
 * hello on a port is the plain one, and a host that lists the feature in its answer is sent a second with the status.
 * The check and the send sit with no await between them, so the port they speak of is the same one.
 */
export const sayHello = async (): Promise<KeyringNativeResponse> => {
    const browser = await browserName();
    const status = await captureStatus();
    if (knowsStatus()) {
        return await nativeRequest({ type: "hello", browser, ...status });
    }
    const plain = await nativeRequest({ type: "hello", browser });
    return knowsStatus() ? await nativeRequest({ type: "hello", browser, ...status }) : plain;
};

// What Passwords answered, when this browser may ask it and it answered at all.
const helloIfReachable = async (): Promise<KeyringNativeResponse | undefined> => {
    if (!(await hasNative())) {
        return undefined;
    }
    try {
        return await sayHello();
    } catch (error) {
        console.warn("intentic: Passwords on this computer did not answer", errorMessage(error));
        return undefined;
    }
};

const factsAfter = async (hello: KeyringNativeResponse | undefined): Promise<NudgeFacts> => {
    const [status, turnedOff, nativeGranted, sandboxes] = await Promise.all([captureStatus(), store.passwordsTurnedOff(), hasNative(), store.sandboxes()]);
    return {
        capturing: status.capturing,
        turnedOff,
        nativeGranted,
        paired: sandboxes.length > 0,
        remember: hello?.type === "hello" && hello.ok ? hello.remember : undefined,
    };
};

// Every change to saving, one at a time: a grant arriving, the page's Turn on and the browser's start can land together,
// and a look taken halfway through one would bring back the page the other just answered.
const serial = serialLock();

const check = async (): Promise<void> => {
    await followNudge(await factsAfter(await helloIfReachable()));
};

/** Tells Passwords how this browser stands, and asks the person to turn saving on when Passwords wants what this browser does not do. */
export const passwordsCheck = async (): Promise<void> => await serial(check);

const unregisterPasswordScript = async (): Promise<void> => {
    await chrome.scripting
        .unregisterContentScripts({ ids: [SCRIPT_ID] })
        // unregistering one never registered throws, and nothing registered is what this wants
        .catch(() => undefined);
};

/** Registers the capture script while saving is on and every site is held, and removes it otherwise; answers whether it is registered. */
export const syncPasswordContentScript = async (): Promise<boolean> => {
    const [enabled, all] = await Promise.all([store.passwordsEnabled(), hasAllSites()]);
    if (!enabled || !all) {
        await unregisterPasswordScript();
        return false;
    }
    // No paired sandbox's own app gets the capture script.
    const [sandboxes, existing] = await Promise.all([store.sandboxes(), registeredScript()]);
    const excludeMatches = [EXCLUDE_INTENTIC];
    for (const sandbox of sandboxes) {
        const own = sandboxOwnOrigin(sandbox.url);
        if (own !== undefined && !excludeMatches.includes(own)) {
            excludeMatches.push(own);
        }
    }
    const script = { id: SCRIPT_ID, matches: [ALL_SITES], excludeMatches, js: ["passwords.js"], runAt: "document_idle" as const, persistAcrossSessions: true };
    if (existing !== undefined) {
        if (
            sameStrings(existing.matches, script.matches) &&
            sameStrings(existing.excludeMatches, script.excludeMatches) &&
            sameStrings(existing.js, script.js) &&
            existing.runAt === script.runAt &&
            existing.persistAcrossSessions === script.persistAcrossSessions
        ) {
            return true;
        }
        await chrome.scripting.updateContentScripts([script]);
    } else {
        await chrome.scripting.registerContentScripts([script]);
    }
    return true;
};

// What a hello that did not throw says about saving now working, in the person's words, when it does not.
const helloNotice = (hello: KeyringNativeResponse): string | undefined => {
    if (hello.type !== "hello") {
        return "Passwords on this computer did not answer.";
    }
    if (!hello.ok) {
        return hello.code === "unavailable" ? INSTALL_APP : `Saving is on here; Passwords on this computer said: ${hello.refusal}`;
    }
    return hello.remember ? undefined : "Saving is on here, but Passwords on this computer is not remembering from browsers yet: turn on Browsers in its settings.";
};

const enable = async (quietBrowser: boolean): Promise<EnableResult> => {
    // Spent here, whichever way it was turned on, so a later grant of a site never turns it on again.
    await store.takePasswordsIntent(Date.now());
    const wasOn = (await captureStatus()).capturing;
    await store.setPasswordsEnabled(true);
    await store.setPasswordsTurnedOff(false);
    let hello: KeyringNativeResponse;
    try {
        if (!(await syncPasswordContentScript())) {
            throw new Error("The browser did not give access to every site, so no sign-in can be seen.");
        }
        hello = await sayHello();
    } catch (error) {
        const missing = error instanceof NativeHostMissing;
        await store.setPasswordsEnabled(false);
        await unregisterPasswordScript();
        await check();
        return { ok: false, message: missing ? INSTALL_APP : errorMessage(error) };
    }
    let notice = helloNotice(hello);
    // The browser's own "Save password?" goes quiet only once Passwords takes what is typed: else nothing would save.
    if (quietBrowser && notice === undefined) {
        const quieted = await quietBrowserSaving().catch((error: Error) => {
            console.warn("intentic: the browser's own password saving could not be turned off", error);
            return false;
        });
        if (!quieted) {
            notice = "Saving is on. The browser's own “Save password?” could not be turned off here: turn it off in its settings.";
        }
    }
    if (!wasOn) {
        await owner("Turned on saving passwords in this browser");
    }
    await followNudge(await factsAfter(hello));
    return notice === undefined ? { ok: true } : { ok: true, notice };
};

/** The one click that turns saving on: the permissions it needs were granted in that click, by the popup or the Passwords page. */
export const enablePasswordsInBrowser = async (options: { readonly quietBrowser: boolean }): Promise<EnableResult> =>
    await serial(async () => await enable(options.quietBrowser));

/** The popup's Turn off: nothing is saved here, the browser's own saving comes back, and Passwords is told. */
export const disablePasswordsInBrowser = async (): Promise<{ readonly ok: true }> =>
    await serial(async () => {
        await store.takePasswordsIntent(Date.now());
        await store.setPasswordsEnabled(false);
        await store.setPasswordsTurnedOff(true);
        await unregisterPasswordScript();
        await restoreBrowserSaving().catch((error: Error) => console.warn("intentic: the browser's own password saving could not be given back", error));
        await owner("Turned off saving passwords in this browser");
        await check();
        return { ok: true as const };
    });

/** The popup's "Stop asking" and "Ask again" for the browser's own "Save password?". */
export const setBrowserSavingQuiet = async (quiet: boolean): Promise<{ readonly ok: boolean; readonly message?: string }> => {
    // The intent its click sent first is spent here when no dialog came to close the popup.
    await store.takePasswordsIntent(Date.now());
    if (!quiet) {
        await restoreBrowserSaving();
        return { ok: true };
    }
    return (await quietBrowserSaving()) ? { ok: true } : { ok: false, message: "The browser did not let this extension change it." };
};

/**
 * Something this extension's saving needs was granted or taken away (`nativeMessaging`, every site, `privacy`). A Turn
 * on pressed in the popup moments ago, whose popup Chrome's dialog closed, finishes here; anything else (a site taken
 * away in the browser's own menu) is only told to Passwords.
 */
export const followPasswordsGrant = async (): Promise<void> =>
    await serial(async () => {
        const intent = await store.takePasswordsIntent(Date.now());
        if (intent !== undefined && (await hasNative()) && (await hasAllSites())) {
            await enable(intent.quietBrowser);
            return;
        }
        await syncPasswordContentScript().catch((error: Error) => console.warn("intentic: the Passwords content script could not be brought in step", error));
        await check();
    });

// What a hello, or the failure to send one, says about saving here. Pure.
const kindOfHello = (hello: KeyringNativeResponse | Error): PasswordsUiKind => {
    if (hello instanceof Error) {
        return { kind: "missing-host", message: hello instanceof NativeHostMissing ? INSTALL_APP : hello.message };
    }
    if (hello.type !== "hello") {
        return { kind: "missing-host", message: "Passwords on this computer did not answer." };
    }
    if (hello.ok) {
        if (!hello.remember) {
            return { kind: "remember-off" };
        }
        return hello.locked ? { kind: "locked" } : { kind: "on", version: hello.version };
    }
    if (hello.code === "unavailable") {
        return { kind: "missing-host", message: INSTALL_APP };
    }
    return hello.code === "locked" ? { kind: "locked" } : { kind: "missing-host", message: hello.refusal };
};

// Short-lived reuse of the last hello for background popup redraws (e.g. activity log updates while the popup is open),
// so agent tool calls don't ping the native keyring binary on every log append. Opening/focusing the popup always asks fresh.
const HELLO_CACHE_MS = 15_000;
let lastHello: { readonly at: number; readonly answer: KeyringNativeResponse | Error } | undefined;

const helloOrError = async (): Promise<KeyringNativeResponse | Error> => {
    let answer: KeyringNativeResponse | Error;
    try {
        answer = await sayHello();
    } catch (error) {
        answer = error instanceof Error ? error : new Error(errorMessage(error));
    }
    lastHello = { at: Date.now(), answer };
    return answer;
};

export const passwordsUiStatus = async (options?: {
    readonly cached?: boolean;
    readonly preloaded?: { readonly enabled: boolean; readonly turnedOff: boolean };
}): Promise<PasswordsUiStatus> => {
    const [enabled, turnedOff, browser, saving, native] = await Promise.all([
        options?.preloaded !== undefined ? options.preloaded.enabled : store.passwordsEnabled(),
        options?.preloaded !== undefined ? options.preloaded.turnedOff : store.passwordsTurnedOff(),
        browserName(),
        browserSaving(),
        hasNative(),
    ]);
    const common = { enabled, browser, browserSaving: saving };
    const cachedHello =
        options?.cached === true && lastHello !== undefined && nativeHostFeatures() !== undefined && Date.now() - lastHello.at < HELLO_CACHE_MS
            ? lastHello.answer
            : undefined;
    // Asked whenever it can be: each hello also tells Passwords how this browser stands.
    const hello = native ? (cachedHello ?? (await helloOrError())) : undefined;
    if (!enabled || hello === undefined) {
        return { kind: "off", turnedOff, ...common };
    }
    return { ...kindOfHello(hello), ...common };
};

export const hostFromSender = (sender: chrome.runtime.MessageSender): string | undefined => {
    const url = sender.tab?.url ?? sender.url;
    if (url === undefined) {
        return undefined;
    }
    try {
        return new URL(url).hostname;
    } catch {
        // an address that does not parse has no site to save or fill for, which is the answer
        return undefined;
    }
};

export type PasswordContentMessage =
    | { readonly type: "capture"; readonly username?: string; readonly password: string; readonly title?: string; readonly failed?: boolean }
    // The user name a sign-in's first step took, when the person continued from it (sign-in-steps.ts).
    | { readonly type: "username"; readonly username: string }
    | { readonly type: "candidates" }
    | { readonly type: "fill"; readonly name: string }
    | { readonly type: "undo"; readonly name: string; readonly at: number }
    | { readonly type: "never" };

export const handlePasswordContentMessage = async (message: PasswordContentMessage, sender: chrome.runtime.MessageSender): Promise<unknown> => {
    const tabId = sender.tab?.id;
    if (tabId === undefined) {
        return { ok: false, error: "Only tabs may use Passwords." };
    }
    const host = hostFromSender(sender);
    if (host === undefined || host === "") {
        return { ok: false, error: "Not an ordinary web page." };
    }
    // The content script skips private windows itself; this holds even if it did not.
    if ((message.type === "capture" || message.type === "username") && sender.tab?.incognito === true) {
        return { ok: false, error: "Nothing is saved from a private window." };
    }
    if ((message.type === "capture" || message.type === "username") && (await store.neverSaveHosts()).includes(host)) {
        return { ok: false, code: "never", refusal: "Never save is set for this site." };
    }
    switch (message.type) {
        case "username": {
            rememberSignInName(tabId, host, message.username);
            return { ok: true };
        }
        case "capture": {
            const username = message.username === undefined || message.username === "" ? signInNameFor(tabId, host) : message.username;
            return await nativeRequest({
                type: "capture",
                browser: await browserName(),
                host,
                username,
                password: message.password,
                title: message.title,
                failed: message.failed,
            });
        }
        case "candidates": {
            return await nativeRequest({ type: "candidates", host });
        }
        case "fill": {
            return await nativeRequest({ type: "fill", host, name: message.name });
        }
        case "undo": {
            return await nativeRequest({ type: "undo", name: message.name, at: message.at });
        }
        case "never": {
            return await nativeRequest({ type: "never", host });
        }
        default:
            return { ok: false, error: "Unknown message." };
    }
};

/** On the worker's wake: a registered script survives restarts. */
export const passwordsStartup = async (): Promise<void> => {
    if (await store.passwordsEnabled()) {
        await syncPasswordContentScript().catch((error: Error) => console.warn("intentic: the Passwords content script could not be registered again", error));
    }
};

export const addNeverSaveHost = async (host: string): Promise<void> => {
    const list = await store.neverSaveHosts();
    if (!list.includes(host)) {
        await store.setNeverSaveHosts([...list, host]);
    }
};
