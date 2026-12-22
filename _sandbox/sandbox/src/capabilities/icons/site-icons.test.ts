import { type Capability, CapabilitySchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { encodePng, FaviconCache } from "../../browser/state/favicons.js";
import type { ResolvedContribution } from "../contributions.js";
import type { OAuthFetch } from "../mcp-oauth/oauth-fetch.js";
import { connectionIcons, iconAddresses, iconSite } from "./site-icons.js";

const card = (platform: string, over: Record<string, unknown>): readonly [string, ResolvedContribution] => [
    `browser:${platform}`,
    { spec: { id: platform, kind: "browser", fields: [], catalog: { name: platform }, ...over } } as unknown as ResolvedContribution,
];
const session = (id: string, config: Record<string, string>): Capability => CapabilitySchema.parse({ id, kind: "browser", config });
const identity = (email: string): Capability => CapabilitySchema.parse({ id: "me", kind: "identity", config: { email } });

const CARDS = new Map([card("website", {}), card("reddit", { homeUrl: "https://www.reddit.com/", catalog: { name: "Reddit", logo: "reddit" } })]);

describe("which site stands for a connection", () => {
    it("is the page a session opens on, unless its tile has a logo", () => {
        expect(iconSite(session("ph", { platform: "website", homeUrl: "https://www.producthunt.com/@ada?tab=1" }), CARDS)).toBe(
            "https://www.producthunt.com",
        );
        expect(iconSite(session("r", { platform: "reddit" }), CARDS)).toBeUndefined();
        expect(iconSite(session("lan", { platform: "website", homeUrl: "http://nas.local/" }), CARDS)).toBeUndefined();
    });

    it("is an identity's mail provider, or its own domain", () => {
        expect(iconSite(identity("Ada@Gmail.com"), CARDS)).toBe("https://mail.google.com");
        expect(iconSite(identity("ada@acme.dev"), CARDS)).toBe("https://acme.dev");
        expect(iconSite(identity("not an address"), CARDS)).toBeUndefined();
    });
});

it("tries an app icon before a favicon, the size nearest a tile's first, and /favicon.ico last", () => {
    const html = `<link rel="icon" href="/16.png" sizes="16x16"><link rel="mask-icon" href="/mask.svg">
        <link href='/touch.png?a=1&amp;b=2' rel='apple-touch-icon' sizes='180x180'><link rel="shortcut icon" href="https://cdn.acme.dev/64.png" sizes="64x64">
        <link rel="icon" href="data:,"><link rel="stylesheet" href="/icon.css">`;
    expect(iconAddresses(html, "https://acme.dev")).toEqual([
        "https://acme.dev/touch.png?a=1&b=2",
        "https://cdn.acme.dev/64.png",
        "https://acme.dev/16.png",
        "https://acme.dev/favicon.ico",
    ]);
});

describe("the icons of a set of connections", () => {
    const png = encodePng(2, 2, new Uint8Array(16).fill(255));
    // Answers each address from a table, 404 for the rest, recording what was asked.
    const web = (answers: Record<string, string | Buffer>) => {
        const asked: string[] = [];
        const request: OAuthFetch = async (input) => {
            asked.push(String(input));
            const body = answers[String(input)];
            return new Response(body === undefined ? null : new Uint8Array(Buffer.from(body)), { status: body === undefined ? 404 : 200 });
        };
        return { asked, requestFor: () => request };
    };

    it("fetches one site once for every account on it, and leaves out a site with none", async () => {
        const { asked, requestFor } = web({ "https://a.dev/": `<link rel=icon href=/i.png>`, "https://a.dev/i.png": png });
        const held = [
            session("one", { platform: "website", homeUrl: "https://a.dev/x" }),
            session("two", { platform: "website", homeUrl: "https://a.dev/y" }),
            session("bare", { platform: "website", homeUrl: "https://b.dev/" }),
        ];
        const icons = await connectionIcons(held, CARDS, { icons: new FaviconCache(), requestFor });
        expect(icons).toEqual([{ icon: `data:image/png;base64,${png.toString("base64")}`, connections: ["one", "two"] }]);
        expect(asked.filter((url) => url.startsWith("https://a.dev"))).toEqual(["https://a.dev/", "https://a.dev/i.png"]);
    });

    it("goes on to /favicon.ico where the page refuses or names something that is no image", async () => {
        const { requestFor } = web({
            "https://a.dev/": `<link rel=icon href=/login>`,
            "https://a.dev/login": "<html>",
            "https://a.dev/favicon.ico": png,
        });
        const icons = await connectionIcons([session("one", { platform: "website", homeUrl: "https://a.dev/" })], CARDS, {
            icons: new FaviconCache(),
            requestFor,
        });
        expect(icons.map(({ connections }) => connections)).toEqual([["one"]]);
    });
});
