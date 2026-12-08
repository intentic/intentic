import { screenBrowserSite } from "@intentic/sandbox-contract/schemas/screen-browser";
import { refusedUrlIn, ruleFor, standingOf } from "./cdp-site-rules.js";

// What a URL is to the owner's allowlist, and how a site the owner types is read: a host and its subdomains, never a
// lookalike; blank and data: documents carry no site; everything that is not the web is refused by its scheme.

describe("a site the owner names", () => {
    it("is read as its host, lowercased, without scheme, port, path or a leading www.", () => {
        expect(screenBrowserSite("https://www.GitHub.com/owner/repo?x=1")).toBe("github.com");
        expect(screenBrowserSite(" mail.google.com ")).toBe("mail.google.com");
        expect(screenBrowserSite("localhost:5173")).toBe("localhost");
        expect(screenBrowserSite("127.0.0.1")).toBe("127.0.0.1");
        for (const nothing of ["", "com", "github", "ftp://github.com", "https://", "exa mple.com", "-bad-.com"]) {
            expect(screenBrowserSite(nothing)).toBeUndefined();
        }
    });
});

describe("where a URL stands", () => {
    const sites = ["github.com", "localhost"];
    it("is allowed on the site and under it, never on a lookalike", () => {
        expect(standingOf("https://github.com/x", sites)).toEqual({ kind: "allowed" });
        expect(standingOf("https://docs.github.com/en", sites)).toEqual({ kind: "allowed" });
        expect(standingOf("http://localhost:3000/", sites)).toEqual({ kind: "allowed" });
        expect(standingOf("wss://github.com/socket", sites)).toEqual({ kind: "allowed" });
        expect(standingOf("https://github.com.evil.example/", sites)).toEqual({ kind: "refused", host: "github.com.evil.example" });
        expect(standingOf("https://notgithub.com/", sites)).toEqual({ kind: "refused", host: "notgithub.com" });
        expect(standingOf("https://www.bank.example/", sites)).toEqual({ kind: "refused", host: "bank.example" });
    });

    it("is neutral for a blank or data: document, follows a blob's origin, and refuses whatever is not the web", () => {
        for (const neutral of ["", "about:blank", "about:srcdoc", "about:blank#x", "data:text/html,<p>hi", "blob:null/abc"]) {
            expect(standingOf(neutral, sites)).toEqual({ kind: "neutral" });
        }
        expect(standingOf("blob:https://github.com/5d1c", sites)).toEqual({ kind: "allowed" });
        expect(standingOf("blob:https://bank.example/5d1c", sites)).toEqual({ kind: "refused", host: "bank.example" });
        expect(standingOf("chrome://settings/passwords", sites)).toEqual({ kind: "refused", host: "chrome://settings" });
        expect(standingOf("chrome-extension://abcdef/popup.html", sites)).toEqual({ kind: "refused", host: "chrome-extension://abcdef" });
        expect(standingOf("file:///root/.ssh/id_ed25519", sites)).toEqual({ kind: "refused", host: "file://" });
    });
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
