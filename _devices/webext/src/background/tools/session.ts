import { type WebExtCookie, webextSessionUrl } from "@intentic/sandbox-contract/webext";
import { askPerson } from "../asking.js";
import { assertScope, RefusedError } from "../policy.js";
import { type PairedSandbox, type SandboxKey, store } from "../store.js";
import { siteCookies } from "./site-cookies.js";
import { type TargetTab, targetTab } from "./tab-access.js";

// Hands a site's session to the sandbox: the only place a credential leaves this browser. Gated by the cookies
// scope and a page confirmation every time, regardless of the confirm setting; cookies go to the sandbox over
// HTTPS directly, never back through the tool-result socket the model reads.

// Maps Chrome's sameSite spelling to the wire's; `unspecified` (Chrome's "not stated") maps to Lax, matching how a
// receiving Chromium already treats it.
const sameSite = (value: chrome.cookies.Cookie["sameSite"]): WebExtCookie["sameSite"] =>
    value === "strict" ? "Strict" : value === "no_restriction" ? "None" : "Lax";

// The site whose session is to move, as its tab's host (what this browser sends it, site-cookies.ts, never a neighbour's),
// and the sandbox it moves between, once the person has said yes on the page. Being on the page only needs read access;
// moving its session is a decision of its own, asked every time.
export const agreedSession = async (
    from: SandboxKey,
    tabId: number | undefined,
    question: (host: string) => string,
    declined: (host: string) => string,
): Promise<{ readonly tab: TargetTab; readonly host: string; readonly sandbox: PairedSandbox }> => {
    assertScope(await store.scopes(from), "cookies");
    const tab = await targetTab(from, "read", tabId);
    const sandbox = await store.sandbox(from);
    if (sandbox === undefined) {
        throw new RefusedError(`This browser is not paired with a sandbox any more.`);
    }
    const host = new URL(tab.url).hostname;
    // allow(silent-catch): a page that went away before it could ask is no agreement, and is refused as one
    if (!(await askPerson(from, tab, question(host), 120_000).catch(() => false))) {
        throw new RefusedError(declined(host));
    }
    return { tab, host, sandbox };
};

export const connectSite = async (from: SandboxKey, account: string, tabId?: number): Promise<string> => {
    const { tab, host, sandbox } = await agreedSession(
        from,
        tabId,
        (site) => `Hand your ${site} sign-in to the sandbox account "${account}"? It will then be able to use ${site} as you, without this browser open.`,
        (site) => `They did not agree to hand over the ${site} session. Leave it: the work can be done here, in their browser.`,
    );

    const jar = await siteCookies(tab.url);
    if (jar.length === 0) {
        throw new RefusedError(`There is no ${host} session in this browser to hand over.`);
    }
    // expires is omitted, not set to undefined: Chromium treats those two differently for a session cookie.
    const cookies: WebExtCookie[] = jar.slice(0, 300).map((cookie) => {
        const carried: { -readonly [K in keyof WebExtCookie]: WebExtCookie[K] } = {
            name: cookie.name,
            value: cookie.value,
            domain: cookie.domain,
            path: cookie.path,
            httpOnly: cookie.httpOnly,
            secure: cookie.secure,
            sameSite: sameSite(cookie.sameSite),
        };
        if (!cookie.session && cookie.expirationDate !== undefined) {
            carried.expires = Math.floor(cookie.expirationDate);
        }
        return carried;
    });

    const response = await fetch(webextSessionUrl(sandbox.url), {
        method: "POST",
        headers: { authorization: `Bearer ${sandbox.token}`, "content-type": "application/json" },
        body: JSON.stringify({ account, origin: host, cookies }),
    });
    const answer = (await response.json().catch(() => ({}))) as { message?: string };
    if (!response.ok) {
        // Prefers the daemon's own message, which names the fixable problem.
        throw new RefusedError(answer.message ?? `The sandbox refused the session (${response.status}).`);
    }
    return answer.message ?? `Handed the ${host} session to "${account}".`;
};
