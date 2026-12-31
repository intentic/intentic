import { isRecord } from "@intentic/base/escape";
import { siteCovers } from "@intentic/sandbox-contract/schemas/screen-browser";
import type { z } from "zod";

// What the site-filtering DevTools proxy (site-filter-proxy.ts) lets through to the owner's own browser, as pure
// decisions: what a URL is to the owner's allowlist, and what one DevTools command may do. The proxy keeps the state
// (which sessions are the agent's, which pages it opened) and asks these.

/** A DevTools message's JSON, parsed at the proxy's socket. */
export type Json = z.infer<ReturnType<typeof z.json>>;
/** A command's parameters, or an answer's result. */
export type JsonFields = Readonly<Record<string, Json>>;

/** The owner's choice as the proxy reads it at every decision. */
export interface SitePolicy {
    readonly paused: boolean;
    readonly sites: readonly string[];
}

/** What a URL is to the allowlist: on an allowed site; neutral (a blank page, a data: document, which carry no
 * sign-in of any site), which keeps whatever standing its page already had; or refused, naming the host. */
export type Standing = { readonly kind: "allowed" } | { readonly kind: "neutral" } | { readonly kind: "refused"; readonly host: string };

const ALLOWED: Standing = { kind: "allowed" };
const NEUTRAL: Standing = { kind: "neutral" };

const BLANK = /^about:(?:blank|srcdoc)(?:[?#].*)?$/is;
const WEB = new Set(["http:", "https:", "ws:", "wss:"]);

/** Where `url` stands for `sites`. A blob: URL stands where its origin does; anything else that is not the web
 * (chrome://, chrome-extension://, file:, devtools://) is refused, named by its scheme. */
export const standingOf = (url: string, sites: readonly string[]): Standing => {
    if (url === "" || BLANK.test(url) || /^data:/i.test(url)) {
        return NEUTRAL;
    }
    const parsed = URL.parse(url);
    if (parsed === null) {
        return { kind: "refused", host: url.slice(0, 80) };
    }
    if (parsed.protocol === "blob:") {
        return parsed.origin === "null" ? NEUTRAL : standingOf(parsed.origin, sites);
    }
    if (!WEB.has(parsed.protocol) || parsed.hostname === "") {
        return { kind: "refused", host: `${parsed.protocol}//${parsed.hostname}` };
    }
    const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
    return sites.some((site) => siteCovers(site, host)) ? ALLOWED : { kind: "refused", host: host.replace(/^www\./, "") };
};

/** What one command may do: go on to the browser, be answered here without reaching it, or be refused because it
 * reads or acts beyond one page's own site. */
export type Rule =
    | { readonly kind: "forward" }
    | { readonly kind: "answer"; readonly result: JsonFields }
    | { readonly kind: "beyond" }
    | { readonly kind: "refused"; readonly host: string };

const FORWARD: Rule = { kind: "forward" };
const BEYOND: Rule = { kind: "beyond" };

// On the browser's own session (no sessionId), only these, besides the Target domain the proxy handles itself: the
// version Playwright asks first, the window a page sits in, and the protocol's own bookkeeping. Everything else at that
// level reaches the whole browser.
const BROWSER_LEVEL = new Set([
    "Browser.getVersion",
    "Browser.getWindowForTarget",
    "Browser.getWindowBounds",
    "Browser.setWindowBounds",
    "SystemInfo.getInfo",
    "SystemInfo.getFeatureState",
    "Schema.getDomains",
    "IO.read",
    "IO.close",
]);

// The Browser domain on a page's session: its version and its own window, nothing browser-wide.
const PAGE_BROWSER = new Set(["Browser.getVersion", "Browser.getWindowForTarget", "Browser.getWindowBounds", "Browser.setWindowBounds"]);

// Whole domains that reach every site in the profile whichever page asks: every origin's service workers, background
// service recordings, extensions, installed web apps, casting, port forwarding, and a trace of every process.
const BEYOND_DOMAINS = new Set(["ServiceWorker", "BackgroundService", "Extensions", "PWA", "Cast", "Tethering", "Tracing"]);

// Storage is every origin's at once (cookies of the whole profile, any origin's data and quota); a frame's own storage
// key is the one part that reads only the page's.
const PAGE_STORAGE = new Set(["Storage.getStorageKeyForFrame", "Storage.getStorageKey"]);

const BEYOND_METHODS = new Set([
    "Network.getAllCookies",
    "Network.clearBrowserCookies",
    "Network.clearBrowserCache",
    // Certificate errors ignored for one session are ignored for the whole browser: the owner's bank behind a forged one.
    "Security.setIgnoreCertificateErrors",
    "Security.setOverrideCertificateErrors",
    "Security.handleCertificateError",
]);

// Where downloads go is the owner's setting, for every site: answered as done and never sent, since refusing it fails
// Playwright's connect when it asks (an attached @playwright/mcp asks nothing, `noDefaults`).
const KEPT_AS_IS = new Set(["Browser.setDownloadBehavior", "Page.setDownloadBehavior"]);

// The parameters that name a site a command acts on or reads: a request's URL, an origin or storage key, a cookie's
// domain. Looked for down to a cookie list's entries and a storage id's fields.
const URL_KEYS = new Set(["url", "urls", "origin", "securityOrigin", "storageKey", "scopeURL", "ownerOrigin", "topLevelSite", "topLevelOrigin"]);
const SCAN_DEPTH = 3;

const isString = (value: Json | undefined): value is string => typeof value === "string";
const isContainer = (value: Json | undefined): value is JsonFields | Json[] => isRecord(value) || Array.isArray(value);

const collectUrlField = (entry: Json | undefined, out: string[]): void => {
    if (isString(entry)) {
        out.push(entry);
        return;
    }
    if (!Array.isArray(entry)) {
        return;
    }
    for (const item of entry) {
        if (isString(item)) {
            out.push(item);
        }
    }
};

// Collects every site-naming string from a command's params in place without cloning objects through Zod.
const collectNamedUrls = (value: Json, cookieDomains: boolean, depth: number, out: string[]): void => {
    if (depth > SCAN_DEPTH || !isContainer(value)) {
        return;
    }
    if (Array.isArray(value)) {
        for (const entry of value) {
            if (isContainer(entry)) {
                collectNamedUrls(entry, cookieDomains, depth + 1, out);
            }
        }
        return;
    }
    for (const [key, entry] of Object.entries(value)) {
        if (URL_KEYS.has(key)) {
            collectUrlField(entry, out);
        } else if (cookieDomains && key === "domain") {
            if (isString(entry) && entry !== "") {
                out.push(`https://${entry.startsWith(".") ? entry.slice(1) : entry}/`);
            }
        } else if (isContainer(entry)) {
            collectNamedUrls(entry, cookieDomains, depth + 1, out);
        }
    }
};

/** The first site a command's parameters name that the allowlist refuses. A string that is not a URL at all (a
 * blocking pattern such as `*.ads.example`) names no site. */
export const refusedUrlIn = (method: string, params: JsonFields, sites: readonly string[]): string | undefined => {
    const urls: string[] = [];
    collectNamedUrls(params, method.startsWith("Network.") || method.startsWith("Storage."), 0, urls);
    for (const text of urls) {
        if (text !== "" && !BLANK.test(text) && URL.parse(text) === null) {
            continue;
        }
        const standing = standingOf(text, sites);
        if (standing.kind === "refused") {
            return standing.host;
        }
    }
    return undefined;
};

/** The rule for a command the proxy does not handle itself (it handles the Target domain, navigation, history and
 * cookie reads), on the browser's session (`page` false) or on one of the agent's pages, frames or workers. */
export const ruleFor = (method: string, params: JsonFields, page: boolean, sites: readonly string[]): Rule => {
    if (KEPT_AS_IS.has(method)) {
        return { kind: "answer", result: {} };
    }
    const domain = method.slice(0, method.indexOf("."));
    if (!page) {
        return BROWSER_LEVEL.has(method) ? FORWARD : BEYOND;
    }
    if (BEYOND_METHODS.has(method) || BEYOND_DOMAINS.has(domain) || domain === "Target") {
        return BEYOND;
    }
    if ((domain === "Browser" && !PAGE_BROWSER.has(method)) || (domain === "Storage" && !PAGE_STORAGE.has(method))) {
        return BEYOND;
    }
    const host = refusedUrlIn(method, params, sites);
    return host === undefined ? FORWARD : { kind: "refused", host };
};
