// Zod-free half of the phone door's wire: URL builders and the pairing code. Split from phone-protocol.ts so the
// editor's pairing dialog does not pull zod in for two string functions. No imports allowed here, ever.

const base = (sandboxUrl: string): string => sandboxUrl.replace(/\/$/, "");

// URL the phone dials, from the sandbox's public URL; carries no credential, the token rides the hello frame.
export const phoneConnectUrl = (sandboxUrl: string): string => `${base(sandboxUrl).replace(/^http/, "ws")}/system/phones/connect`;

// Where the phone redeems its one-time pairing for its durable token (header `x-intentic-pair`).
export const phoneEnrollUrl = (sandboxUrl: string): string => `${base(sandboxUrl)}/system/phones/enroll`;

// Where the phone collects an APK it was asked to install, on its enrollment token. The daemon recognises calls to the tool
// on their way to the phone and adds the one-time ticket the file is collected with (the sandbox's phones/apk-tickets.ts),
// so a phone can never ask for a file on its own say-so.
export const phoneFileUrl = (sandboxUrl: string): string => `${base(sandboxUrl)}/system/phones/file`;
export const PHONE_INSTALL_TOOL = "install_app";

// How long a ticket waits to be collected: the phone collects the file before it asks the person anything, and a call may
// first have to wake it.
export const PHONE_FILE_TICKET_TTL_MS = 2 * 60_000;

// The largest APK that crosses. Debug builds of games and Flutter apps run past 100 MB; it is streamed on both sides.
export const PHONE_APK_MAX_BYTES = 300 * 1024 * 1024;

// One code rather than two fields, like the browser extension's: base64url of {url, token}, the prefix versioning the
// format. `token` is single-use and expires in ten minutes.
const PAIRING_PREFIX = "ixp1_";

// Where a pairing opens: an App Link the app claims (intentic.dev serves its assetlinks.json), so scanning the code
// with the phone's camera opens the app straight on the pairing screen, and a phone without the app lands on the page
// that offers it. The code rides the fragment, which no server ever receives, so no access log holds a live pairing.
export const PHONE_PAIR_LINK = "https://intentic.dev/phone/pair";

// A watch has no camera to scan with, so its code is scanned by the phone beside it: this link opens Intentic Device on
// that phone, which sends the code on to the watch instead of pairing itself. The code inside is the same.
export const WATCH_PAIR_LINK = "https://intentic.dev/watch/pair";

const base64url = (value: string): string => btoa(value).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

export const phonePairingCode = (pairing: { readonly url: string; readonly token: string }): string =>
    `${PAIRING_PREFIX}${base64url(JSON.stringify({ url: pairing.url, token: pairing.token }))}`;

export const phonePairingLink = (pairing: { readonly url: string; readonly token: string }): string =>
    `${PHONE_PAIR_LINK}#${phonePairingCode(pairing)}`;

export const watchPairingLink = (pairing: { readonly url: string; readonly token: string }): string =>
    `${WATCH_PAIR_LINK}#${phonePairingCode(pairing)}`;

// The phone's side, and the editor's for a pasted code; undefined for anything not one of ours. Accepts the bare code
// or the whole link (a phone's or a watch's), since a person may paste either.
export const parsePhonePairingCode = (input: string): { readonly url: string; readonly token: string } | undefined => {
    const trimmed = input.trim();
    // The site serves the page with a trailing slash, so a link copied out of the browser may carry one.
    const linked = [`${PHONE_PAIR_LINK}#`, `${PHONE_PAIR_LINK}/#`, `${WATCH_PAIR_LINK}#`, `${WATCH_PAIR_LINK}/#`].find((prefix) =>
        trimmed.startsWith(prefix),
    );
    const code = linked === undefined ? trimmed : trimmed.slice(linked.length);
    if (!code.startsWith(PAIRING_PREFIX)) {
        return undefined;
    }
    try {
        const padded = code.slice(PAIRING_PREFIX.length).replaceAll("-", "+").replaceAll("_", "/");
        const decoded = JSON.parse(atob(padded)) as { url?: unknown; token?: unknown };
        if (typeof decoded.url !== "string" || typeof decoded.token !== "string" || decoded.token === "" || !/^https?:\/\//.test(decoded.url)) {
            return undefined;
        }
        return { url: decoded.url, token: decoded.token };
    } catch {
        // atob and JSON.parse only throw on a code that is not base64 or not JSON, which is no pairing code, the same as the checks above.
        return undefined;
    }
};
