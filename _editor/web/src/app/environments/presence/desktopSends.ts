import { webextPairingCode, type WebextPairing } from "@intentic/sandbox-contract/protocol/doors/webext-links";
import { desktopApp, openDesktopLink } from "../desktop";

// A DOWNLOAD OF INTENTIC BROWSER'S, GOING TO A SANDBOX THE BROWSER IS NOT CONNECTED TO (2026-12-27): the app cannot ask a
// sandbox anything, so it asks a page of the hosted editor for a pass, which that page has the sandbox make under the
// person's own session (the app's browser/downloads/pass.rs). The file itself never comes by here.

/** What the app asks one for. */
interface DesktopSend {
    readonly sandbox: string;
    /** Its own name for the sending: a UUID, which nobody but this page was told. */
    readonly upload: string;
}

/** Why there is no pass: the sandbox's status, none where it said nothing, and its words. */
export interface DesktopSendRefusal {
    readonly status?: number;
    readonly said?: string;
}

const WANTED = `intentic-desktop-send`;

/** Whether this app asks, and of this page: one of the account's (as desktopPresence.ts `desktopTakesPresence`). */
const isAsked = (): boolean => desktopApp()?.sendPasses === true && window.__INTENTIC_SANDBOX_FACE__ !== true;

const say = (told: Record<string, string>): void => openDesktopLink(`intentic://send-pass?${new URLSearchParams(told).toString()}`);

const isSend = (told: unknown): told is DesktopSend =>
    typeof told === `object` &&
    told !== null &&
    `sandbox` in told &&
    typeof told.sandbox === `string` &&
    `upload` in told &&
    typeof told.upload === `string`;

/** Answers each the app asks for with what `pass` makes, until the answer is called. */
export const answerDesktopSends = (pass: (send: DesktopSend) => Promise<WebextPairing | DesktopSendRefusal>): (() => void) => {
    if (!isAsked()) {
        return () => {};
    }
    const heard = new Set<string>();
    const hear = async (event: Event): Promise<void> => {
        const send: unknown = event instanceof CustomEvent ? event.detail : undefined;
        // It asks again of a page that says it is there.
        if (!isSend(send) || heard.has(send.upload)) {
            return;
        }
        heard.add(send.upload);
        const made = await pass(send);
        if (`token` in made) {
            say({ for: send.upload, code: webextPairingCode(made) });
        } else {
            say({ for: send.upload, status: String(made.status ?? 0), ...(made.said === undefined ? {} : { said: made.said.slice(0, 300) }) });
        }
    };
    const listen = (event: Event): void => void hear(event);
    window.addEventListener(WANTED, listen);
    // One the app opened to be asked was asked before it listened.
    say({});
    return () => window.removeEventListener(WANTED, listen);
};
