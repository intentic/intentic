import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { unstubbed } from "@intentic/testing";
import type { Keyboard, Page } from "playwright";
import { accountSites, type AccountsDeps, fieldWithFocus, generatePassword, typeCredential } from "./accounts-tools.js";

// Every character class present, since a generated password must never fail a site's complexity check without the agent
// seeing why.
test("a generated password satisfies the strictest common site policy, and is never the same twice", () => {
    expect(new Set(Array.from({ length: 200 }, () => generatePassword())).size).toBe(200);
    for (let round = 0; round < 50; round += 1) {
        const password = generatePassword();
        expect(password).toHaveLength(20);
        expect(password).toMatch(/[a-z]/);
        expect(password).toMatch(/[A-Z]/);
        expect(password).toMatch(/[0-9]/);
        expect(password).toMatch(/[!@#$%^*\-_+=]/);
        // No characters outside the declared sets; an exotic one is a character some site rejects.
        expect(password).toMatch(/^[a-zA-Z0-9!@#$%^*\-_+=]+$/);
    }
});

// type_credential: the stored value reaches a page only on the account's own site. The page is a fake whose url, focus
// check and keyboard are all the tool touches; the site comes from the sign-in URLs the account's card resolves to.

const REDDIT_URLS = ["https://www.reddit.com/login/", "https://www.reddit.com/"];
const X_URLS = ["https://x.com/i/flow/login", "https://x.com/home"];

interface Typing {
    readonly deps: AccountsDeps;
    readonly page: Page;
    readonly typed: string[];
    readonly releases: string[];
    // Where the page is, movable mid-call to stand for a navigation while the release is decided.
    at: string;
}

const typing = (capability: Capability, signInUrls: readonly string[], at: string, onRelease?: (state: Typing) => void): Typing => {
    const typed: string[] = [];
    const releases: string[] = [];
    const state: Typing = {
        typed,
        releases,
        at,
        page: unstubbed<Page>("page", {
            url: () => state.at,
            // focusedEditable's probe: a text field has focus.
            // SAFETY: the tool reads evaluate's answer only as focusedEditable's boolean, which this fake always gives.
            evaluate: (async () => true) as Page["evaluate"],
            keyboard: unstubbed<Keyboard>("keyboard", {
                type: async (text) => {
                    typed.push(text);
                },
            }),
        }),
        deps: unstubbed<AccountsDeps>("accounts", {
            accounts: [capability.id],
            capabilities: unstubbed<AccountsDeps["capabilities"]>("capabilities", {
                get: async (id) => (id === capability.id ? capability : undefined),
            }),
            signInUrls: async () => signInUrls,
            release: async (_account, _lane, detail) => {
                releases.push(detail);
                onRelease?.(state);
                return { ok: true };
            },
        }),
    };
    return state;
};

const reddit: Capability = { id: "reddit-main", kind: "browser", config: { platform: "reddit", username: "radar", password: "Xk4!mQ2pRt7@wZ9aBc1_" } };

test("types the stored password on the account's own site, its subdomains and its platform's other sign-in domain, and never says it", async () => {
    const state = typing(reddit, REDDIT_URLS, "https://www.reddit.com/login/");
    const result = await typeCredential(state.deps, "reddit-main", "password", () => state.page);
    expect(result).toEqual({ content: [{ type: "text", text: "typed the stored password on reddit.com (not shown)" }] });
    expect(state.typed).toEqual(["Xk4!mQ2pRt7@wZ9aBc1_"]);
    expect(state.releases).toEqual(["type the stored password for reddit-main on reddit.com"]);

    const subdomain = typing(reddit, REDDIT_URLS, "https://old.reddit.com/login");
    await typeCredential(subdomain.deps, "reddit-main", "username", () => subdomain.page);
    expect(subdomain.typed).toEqual(["radar"]);
    const x: Capability = { id: "x-main", kind: "browser", config: { platform: "x", password: "pw-x-0011" } };
    const renamed = typing(x, X_URLS, "https://twitter.com/i/flow/login");
    await typeCredential(renamed.deps, "x-main", "password", () => renamed.page);
    expect(renamed.typed).toEqual(["pw-x-0011"]);
});

test("a lookalike page gets nothing, and raises no approval card", async () => {
    const lookalikes = [
        ["https://reddit-login.example/login", "reddit-login.example"],
        ["https://www.reddit.com.evil.example/login", "reddit.com.evil.example"],
        // Userinfo reads as the site to a person, not to the browser, which goes to the host after the "@".
        ["https://www.reddit.com@evil.example/login", "evil.example"],
    ] as const;
    for (const [url, host] of lookalikes) {
        for (const field of ["username", "password"] as const) {
            const state = typing(reddit, REDDIT_URLS, url);
            const result = await typeCredential(state.deps, "reddit-main", field, () => state.page);
            expect(result).toEqual({
                content: [
                    {
                        type: "text",
                        text: `this page is on ${host}, but "reddit-main" signs in on reddit.com; open the real sign-in page first. Nothing was typed`,
                    },
                ],
                isError: true,
            });
            expect(state.typed).toEqual([]);
            expect(state.releases).toEqual([]);
        }
    }
});

test("an account with no known site names the page's host to whoever approves, and in the result", async () => {
    const orphan: Capability = { id: "shop", kind: "browser", config: { platform: "shopsite", password: "pw-shop-77" } };
    const state = typing(orphan, [], "https://checkout.shop.example/signin");
    const result = await typeCredential(state.deps, "shop", "password", () => state.page);
    expect(state.releases).toEqual(["type the stored password for shop on checkout.shop.example, a site nothing on record ties shop to"]);
    expect(result).toEqual({ content: [{ type: "text", text: "typed the stored password on checkout.shop.example (not shown)" }] });
    expect(state.typed).toEqual(["pw-shop-77"]);
});

test("a page that moves while the release is decided gets nothing", async () => {
    const state = typing(reddit, REDDIT_URLS, "https://www.reddit.com/login/", (moving) => {
        moving.at = "https://reddit-login.example/login";
    });
    const result = await typeCredential(state.deps, "reddit-main", "password", () => state.page);
    expect(result).toEqual({
        content: [
            { type: "text", text: "the page moved to reddit-login.example while the release was decided; nothing was typed: call this again" },
        ],
        isError: true,
    });
    expect(state.typed).toEqual([]);
});

test("an email provider's sign-in host stands for the provider's whole domain family", () => {
    expect(accountSites(["https://accounts.google.com/"])).toEqual(["google.com", "youtube.com"]);
    expect(accountSites(["https://login.live.com/"])).toEqual(["live.com", "microsoft.com", "microsoftonline.com", "outlook.com"]);
    // A site no family names stays itself, "www." dropped; one a card wrote bare reads as a site grant does.
    expect(accountSites(["https://saldeo.brainshare.pl/app/uruchamianie.html", "npmjs.com"])).toEqual(["saldeo.brainshare.pl", "npmjs.com"]);
});

// The probe runs in the page, so it is run here against a page's focus chain as the DOM answers it: each shadow root's
// host is the document's focused element, and the field itself only its root's.
test("a field focused inside a shadow root is found, and only a field is one", () => {
    interface Focused {
        readonly tagName: string;
        readonly isContentEditable?: boolean;
        readonly getAttribute: () => string | null;
        readonly shadowRoot?: { readonly activeElement: Focused | null };
    }
    const field = (tagName: string, type: string | null = null): Focused => ({ tagName, getAttribute: () => type });
    const host = (inside: Focused | null): Focused => ({ ...field("X-CHAT"), shadowRoot: { activeElement: inside } });
    const asked = (activeElement: Focused | null) => {
        const had = Object.getOwnPropertyDescriptor(globalThis, "document");
        Object.defineProperty(globalThis, "document", { value: { activeElement }, configurable: true });
        try {
            return fieldWithFocus();
        } finally {
            if (had === undefined) {
                Reflect.deleteProperty(globalThis, "document");
            } else {
                Object.defineProperty(globalThis, "document", had);
            }
        }
    };
    expect(asked(field("INPUT", "text"))).toBe("text");
    expect(asked(field("INPUT", "password"))).toBe("password");
    expect(asked(host(field("INPUT", "text")))).toBe("text");
    expect(asked(host(host(field("INPUT", "password"))))).toBe("password");
    expect(asked({ ...field("DIV"), isContentEditable: true })).toBe("text");
    expect(asked(host(field("BUTTON")))).toBeUndefined();
    expect(asked(host(null))).toBeUndefined();
    expect(asked(null)).toBeUndefined();
});
