import { type PasswordsNudge, store } from "../store.js";
import { refreshBadge } from "../tools/access.js";

// ASKING ONCE TO SAVE SIGN-INS FROM THIS BROWSER. Saving needs this extension to hold every site and to reach the
// desktop app's native host, both optional permissions only a click can grant, so until somebody clicks, nothing is
// saved, however Passwords on this computer is set. When it should be, the toolbar badge says so and a page of the
// extension's own (passwords.html) opens with one button: opened once for that state, never on every start, and asked
// again only after saving worked and then stopped. The person's Not now takes the badge away; the popup's Passwords
// row still turns it on.
//
// When does Passwords want it? With `nativeMessaging` held, Passwords answers that itself: its hello's `remember`
// (the vault's "remember from browsers"). Without it this extension cannot ask anything (the browser exposes no
// native messaging at all, and nothing can tell whether the host is installed), so a paired sandbox stands for it:
// someone who pairs a sandbox uses Intentic, and Passwords comes with its desktop app. On a computer without the app
// the click answers "install the desktop app" and changes nothing.

export type NudgeReason = PasswordsNudge["reason"];

export interface NudgeFacts {
    // Saving switched on here and its script registered on every site.
    readonly capturing: boolean;
    // The person turned saving off in this browser.
    readonly turnedOff: boolean;
    readonly nativeGranted: boolean;
    readonly paired: boolean;
    // Passwords' own answer, when it could be asked: whether it remembers from browsers.
    readonly remember: boolean | undefined;
}

/** Why this browser should be asked to turn saving on, or nothing. Pure. */
export const nudgeReason = (facts: NudgeFacts): NudgeReason | undefined => {
    if (facts.capturing || facts.turnedOff) {
        return undefined;
    }
    if (!facts.nativeGranted) {
        return facts.paired ? "no-native" : undefined;
    }
    return facts.remember === true ? "wanted" : undefined;
};

export const PASSWORDS_PAGE = "passwords.html";

// In the window the person last used, in front: a page of its own the person reads, never one of the agent's. With no
// ordinary window open (the browser still starting, or only a private window) it waits for the next look.
const openPage = async (): Promise<boolean> => {
    try {
        const window = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
        if (window.id === undefined || window.incognito === true) {
            return false;
        }
        await chrome.tabs.create({ windowId: window.id, url: chrome.runtime.getURL(PASSWORDS_PAGE), active: true });
        return true;
    } catch (error) {
        console.warn("intentic: the Passwords page could not be opened yet", error);
        return false;
    }
};

let queue: Promise<unknown> = Promise.resolve();
const serial = async <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next;
    return await next;
};

/** Brings the badge and the page in step with what is true now. */
export const followNudge = async (facts: NudgeFacts, now = Date.now()): Promise<void> => {
    await serial(async () => {
        const reason = nudgeReason(facts);
        const kept = await store.passwordsNudge();
        if (reason === undefined) {
            // Saving works, or the person turned it off: the next time it stops is a new state, asked about again.
            if (facts.capturing || facts.turnedOff) {
                await store.setPasswordsNudge(undefined);
            } else if (kept?.active === true) {
                await store.setPasswordsNudge({ ...kept, active: false });
            }
        } else if (kept?.shown === true) {
            await store.setPasswordsNudge({ ...kept, reason, active: true });
        } else {
            const next: PasswordsNudge = { reason, shown: false, dismissed: kept?.dismissed ?? false, active: true, at: kept?.at ?? now };
            await store.setPasswordsNudge(next);
            if (await openPage()) {
                await store.setPasswordsNudge({ ...next, shown: true, at: now });
            }
        }
        await refreshBadge();
    });
};

/** A page that could not open before (no window yet) opens now; nothing else moves. */
export const retryNudgePage = async (now = Date.now()): Promise<void> => {
    await serial(async () => {
        const kept = await store.passwordsNudge();
        if (kept === undefined || !kept.active || kept.shown || kept.dismissed) {
            return;
        }
        if (await openPage()) {
            await store.setPasswordsNudge({ ...kept, shown: true, at: now });
        }
    });
};

/** The person's Not now: no badge, and no page, until saving has worked and stopped again. */
export const dismissNudge = async (): Promise<void> => {
    await serial(async () => {
        const kept = await store.passwordsNudge();
        if (kept !== undefined) {
            await store.setPasswordsNudge({ ...kept, shown: true, dismissed: true });
        }
        await refreshBadge();
    });
};
