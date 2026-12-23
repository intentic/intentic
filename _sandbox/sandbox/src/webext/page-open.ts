import { errorMessage } from "@intentic/base/errors";
import type { WebExtCookie, WebExtPage, WebExtPageAnswer } from "@intentic/sandbox-contract/schemas/webext";
import type { openOwnBrowser } from "../browser/sessions/own-browser.js";
import { chromiumCookies } from "./session-import.js";

// A page the person opened in this sandbox from Intentic Browser on their computer: a tab of their own window here, the one
// no agent starts or drives (browser/sessions/own-browser.ts). Their sign-in for the site comes along only where they said
// so in that browser, which is asked each time; from then on this window is signed in as them.
//
// The browser sends what it would send the page's own host. That is checked here as well: a sign-in for one site must not be
// a way to put another site's cookies into the person's profile, whoever holds the token.

// Whether the page's host is sent this cookie: its own, or one a parent domain shares with its subdomains.
const sentTo = (host: string, { domain }: WebExtCookie): boolean => {
    const at = domain.toLowerCase();
    return at.startsWith(".") ? host === at.slice(1) || host.endsWith(at) : host === at;
};

const webPage = (url: string): URL | undefined => {
    const parsed = URL.canParse(url) ? new URL(url) : undefined;
    return parsed !== undefined && /^https?:$/u.test(parsed.protocol) ? parsed : undefined;
};

export interface PageOpened {
    readonly status: 200 | 400 | 503;
    readonly answer: WebExtPageAnswer;
}

export const openSentPage = async (
    { url, cookies = [] }: WebExtPage,
    open: (url: string, signIn: Parameters<typeof openOwnBrowser>[2]) => Promise<unknown>,
): Promise<PageOpened> => {
    const page = webPage(url);
    if (page === undefined) {
        return { status: 400, answer: { ok: false, message: "That is not the address of a web page." } };
    }
    if (!cookies.every((cookie) => sentTo(page.hostname.toLowerCase(), cookie))) {
        return { status: 400, answer: { ok: false, message: `That sign-in is not one for ${page.hostname}, so nothing was opened.` } };
    }
    try {
        await open(page.href, chromiumCookies(cookies));
        return { status: 200, answer: { ok: true } };
    } catch (error) {
        // The error's own words, never the sign-in: with one, Chromium's refusal of a cookie could quote it.
        const why = cookies.length === 0 ? `: ${errorMessage(error)}` : ".";
        return { status: 503, answer: { ok: false, message: `The sandbox's browser did not open the page${why}` } };
    }
};
