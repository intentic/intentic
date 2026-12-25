import { screenBrowserSite } from "@intentic/sandbox-contract/schemas/screen-browser";
import { refusedUrlIn, ruleFor, standingOf } from "./cdp-site-rules.js";

// What a URL is to the owner's allowlist, and how a site the owner types is read: a host and its subdomains, never a
// lookalike; blank and data: documents carry no site; everything that is not the web is refused by its scheme.

test.each([
    ["https://www.GitHub.com/owner/repo?x=1", "github.com"],
    [" mail.google.com ", "mail.google.com"],
    ["localhost:5173", "localhost"],
    ["127.0.0.1", "127.0.0.1"],
    ...["", "com", "github", "ftp://github.com", "https://", "exa mple.com", "-bad-.com"].map((nothing) => [nothing, undefined] as const),
])("the site %j an owner names is kept as %s", (typed, site) => {
    expect(screenBrowserSite(typed)).toBe(site);
});

test.each([
    // On the site and under it, never on a lookalike.
    ["https://github.com/x", "allowed"],
    ["https://docs.github.com/en", "allowed"],
    ["http://localhost:3000/", "allowed"],
    ["wss://github.com/socket", "allowed"],
    ["https://github.com.evil.example/", "github.com.evil.example"],
    ["https://notgithub.com/", "notgithub.com"],
    ["https://www.bank.example/", "bank.example"],
    // A blank or data: document has no site, a blob has its origin's, and whatever is not the web is refused.
    ["", "neutral"],
    ["about:blank#x", "neutral"],
    ["about:srcdoc", "neutral"],
    ["data:text/html,<p>hi", "neutral"],
    ["blob:null/abc", "neutral"],
    ["blob:https://github.com/5d1c", "allowed"],
    ["blob:https://bank.example/5d1c", "bank.example"],
    ["chrome://settings/passwords", "chrome://settings"],
    ["chrome-extension://abcdef/popup.html", "chrome-extension://abcdef"],
    ["file:///root/.ssh/id_ed25519", "file://"],
])("%s stands as %s", (url, stands) => {
    const standing = standingOf(url, ["github.com", "localhost"]);
    expect(standing.kind === "refused" ? standing.host : standing.kind).toBe(stands);
});

describe("a command's own reach", () => {
    it("is judged by every site its parameters name, down to a cookie's domain and a storage id's origin", () => {
        const sites = ["github.com"];
        expect(refusedUrlIn("Network.setCookies", { cookies: [{ name: "a", domain: ".github.com" }, { name: "b", domain: ".bank.example" }] }, sites)).toBe("bank.example");
        expect(refusedUrlIn("IndexedDB.requestDatabaseNames", { storageBucket: { storageKey: "https://bank.example/" } }, sites)).toBe("bank.example");
        expect(refusedUrlIn("Network.setBlockedURLs", { urls: ["*.png", "*ads*"] }, sites)).toBeUndefined();
        expect(refusedUrlIn("Runtime.evaluate", { expression: "fetch('https://bank.example')" }, sites)).toBeUndefined();
    });

    it("keeps the browser's own session to the version, windows and protocol bookkeeping", () => {
        expect(ruleFor("Browser.getVersion", {}, false, [])).toEqual({ kind: "forward" });
        expect(ruleFor("Storage.getCookies", {}, false, [])).toEqual({ kind: "beyond" });
        expect(ruleFor("Runtime.evaluate", {}, false, [])).toEqual({ kind: "beyond" });
        expect(ruleFor("Runtime.evaluate", {}, true, [])).toEqual({ kind: "forward" });
        expect(ruleFor("Browser.setWindowBounds", {}, true, [])).toEqual({ kind: "forward" });
        expect(ruleFor("Browser.getBrowserCommandLine", {}, true, [])).toEqual({ kind: "beyond" });
        expect(ruleFor("Storage.getStorageKeyForFrame", {}, true, [])).toEqual({ kind: "forward" });
        expect(ruleFor("Page.setDownloadBehavior", {}, true, [])).toEqual({ kind: "answer", result: {} });
    });
});
