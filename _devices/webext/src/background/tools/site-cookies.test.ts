import type { WebExtCookie, WebExtSessionExportResult } from "@intentic/sandbox-contract/webext";
import { askConfirm } from "../../page/overlay.js";
import { store } from "../store.js";
import { callTool, installAgentPage, SANDBOX } from "../tool-calls.testing.js";

// connect_site and lend_site as this browser runs them: which cookies leave for the sandbox, and which of the ones it
// sends back are written. "The site" is the tab's host and what this browser sends it, never everything under its last
// two labels, which read every *.co.uk cookie for bbc.co.uk and every other github.io site's for one of them.

const PAGE = "https://www.bbc.co.uk/news";

// A cookie as Chrome stores it; `domain` is Chrome's spelling, a leading dot for one that covers subdomains.
const cookie = (name: string, domain: string, path = "/"): chrome.cookies.Cookie => ({
    name,
    value: `${name}-value`,
    domain,
    path,
    secure: true,
    httpOnly: true,
    sameSite: "lax",
    session: true,
});

// The jar, matched as Chrome matches it: `url` by host (host-only exact, a dotted domain on the host or a parent),
// path prefix and https; `domain` by the cookie's domain being that one or under it.
let jar: chrome.cookies.Cookie[] = [];
let written: string[] = [];
const bare = (domain: string): string => domain.replace(/^\./, "");
const getAll = async (details: { url?: string; domain?: string }): Promise<chrome.cookies.Cookie[]> => {
    if (details.domain !== undefined) {
        const wanted = details.domain;
        return jar.filter((each) => bare(each.domain) === wanted || bare(each.domain).endsWith(`.${wanted}`));
    }
    const url = new URL(details.url ?? "");
    return jar.filter((each) => {
        const onHost = each.domain.startsWith(".")
            ? url.hostname === bare(each.domain) || url.hostname.endsWith(each.domain)
            : url.hostname === each.domain;
        const onPath = each.path === "/" || url.pathname === each.path || url.pathname.startsWith(`${each.path}/`);
        return onHost && onPath && (url.protocol === "https:" || !each.secure);
    });
};

let agrees: boolean;
let posted: { url: string; body: unknown }[];
let door: WebExtSessionExportResult;
const realFetch = globalThis.fetch;

beforeEach(async () => {
    jar = [];
    written = [];
    posted = [];
    door = { ok: false, message: "No answer set." };
    agrees = true;
    installAgentPage(
        { tabs: () => [{ id: 7, url: PAGE }], run: (func) => (func === askConfirm ? agrees : undefined) },
        {
            cookies: {
                getAll,
                set: async (details: { name: string; domain?: string; url: string }) => {
                    const domain = details.domain ?? new URL(details.url).hostname;
                    written.push(`${details.name} on ${domain}`);
                    return cookie(details.name, domain);
                },
            },
        },
    );
    globalThis.fetch = Object.assign(
        async (to: string | URL | Request, init?: RequestInit) => {
            posted.push({ url: String(to), body: JSON.parse(String(init?.body)) });
            return Response.json(door);
        },
        { preconnect: realFetch.preconnect },
    );
    await store.addSandbox({ url: SANDBOX, token: "iwx_token" });
    await store.setScopes(SANDBOX, { read: "on", act: "on", screenshot: "off", cookies: "on", scripts: "off", confirm: "sensitive" });
    await store.setMode("https://www.bbc.co.uk/*", "read");
});

afterEach(() => {
    globalThis.fetch = realFetch;
});

const call = async (name: "connect_site" | "lend_site") => await callTool(name, { account: "work" });
const handedOver = (): string[] =>
    // SAFETY: the one body connect_site posts is the session import it built from WebExtCookie values.
    ((posted[0]?.body as { cookies?: WebExtCookie[] } | undefined)?.cookies ?? []).map((each) => `${each.name} on ${each.domain}${each.path}`);

test("the hand-over takes what the browser sends the site, never its neighbours under the same last two labels", async () => {
    jar = [
        cookie("host", "www.bbc.co.uk"),
        cookie("parent", ".bbc.co.uk"),
        cookie("api", "www.bbc.co.uk", "/api"),
        cookie("bank", ".barclays.co.uk"),
        cookie("sibling", "shop.bbc.co.uk"),
        cookie("child", "img.www.bbc.co.uk"),
    ];
    const handed = await call("connect_site");
    expect(handed.isError).toBe(false);
    // Its own cookies on another path go too; a bank's, a sibling's and a subdomain's never do.
    expect(handedOver().sort()).toEqual(["api on www.bbc.co.uk/api", "host on www.bbc.co.uk/", "parent on .bbc.co.uk/"]);
    expect(posted[0]?.body).toMatchObject({ account: "work", origin: "www.bbc.co.uk" });
});

test("a session moves only on the person's yes, whatever their confirm setting says", async () => {
    await store.setScopes(SANDBOX, { read: "on", act: "on", screenshot: "off", cookies: "on", scripts: "off", confirm: "never" });
    jar = [cookie("host", "www.bbc.co.uk")];
    agrees = false;
    expect((await call("connect_site")).isError).toBe(true);
    expect((await call("lend_site")).isError).toBe(true);
    expect(posted).toEqual([]);
    expect(written).toEqual([]);
});

test("lending writes only the site's own cookies and the domains its cookies here already use", async () => {
    jar = [cookie("parent", ".bbc.co.uk")];
    const lent = (name: string, domain: string): WebExtCookie => ({
        name,
        value: "v",
        domain,
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
    });
    door = {
        ok: true,
        message: "Lent.",
        cookies: [
            lent("host", "www.bbc.co.uk"),
            lent("covering", ".www.bbc.co.uk"),
            lent("parent", ".bbc.co.uk"),
            lent("bank", ".barclays.co.uk"),
            lent("suffix", ".co.uk"),
            // The parent as a host-only cookie is another host's.
            lent("parent-host", "bbc.co.uk"),
            lent("sibling", "shop.bbc.co.uk"),
        ],
    };
    const answer = await call("lend_site");
    expect(answer.isError).toBe(false);
    expect(posted[0]?.body).toEqual({ account: "work", domain: "www.bbc.co.uk" });
    expect(written.sort()).toEqual(["covering on .www.bbc.co.uk", "host on www.bbc.co.uk", "parent on .bbc.co.uk"]);
    expect(answer.text).toContain("4 of its cookies were for other sites and were left out.");
});

test("a lent session with nothing for this site changes nothing", async () => {
    door = {
        ok: true,
        message: "Lent.",
        cookies: [{ name: "bank", value: "v", domain: ".barclays.co.uk", path: "/", httpOnly: true, secure: true, sameSite: "Lax" }],
    };
    const answer = await call("lend_site");
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("nothing changed in this browser");
    expect(written).toEqual([]);
});
