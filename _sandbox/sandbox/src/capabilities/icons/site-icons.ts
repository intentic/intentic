import type { Capability, CapabilityIcons } from "@intentic/sandbox-contract/schemas/capabilities";
import { FaviconCache, iconDataUrl } from "../../browser/state/favicons.js";
import { browserUrls, contributionFor, type ResolvedContribution } from "../contributions.js";
import { type OAuthFetch, secureOAuthFetch } from "../mcp-oauth/oauth-fetch.js";

// The icon of the site a browser session is on, or of the provider an identity's mail is with, for a connection whose
// tile has no logo of its own: a dozen generic sessions wore one globe. Fetched by the daemon as a stranger would, with no
// cookie and no account named, and handed to the page as a data: URL, so neither an icon service nor the person's own
// browser asks anyone which sites this sandbox holds accounts on. page-favicon.ts is the sibling for an open tab, whose
// icon comes through the tab itself; a connection has no tab until somebody opens it.

// A tile's mark is about 28 CSS pixels, so a 64-pixel picture is sharp on a 2x display.
const WANTED_PX = 64;
// The size a page's own list is searched for: an apple-touch-icon is usually 180, and some sites list ten.
const LISTED_PX = 120;
const MAX_ICON_BYTES = 40 * 1024;
// One site's whole share of a read, its page and every icon tried.
const SITE_TIMEOUT_MS = 8000;
// How many of a page's icons are tried before its /favicon.ico.
const MAX_LISTED = 3;

// Where the providers people hold mail with keep their icon, by address domain; any other domain is its own site. Microsoft's
// is its company site, since Outlook answers 417 to anything that is not a browser (2026-12-22).
const MAIL_SITES: Readonly<Record<string, string>> = {
    "gmail.com": "https://mail.google.com",
    "googlemail.com": "https://mail.google.com",
    "outlook.com": "https://www.microsoft.com",
    "hotmail.com": "https://www.microsoft.com",
    "live.com": "https://www.microsoft.com",
    "yahoo.com": "https://mail.yahoo.com",
    "proton.me": "https://mail.proton.me",
    "protonmail.com": "https://mail.proton.me",
    "icloud.com": "https://www.icloud.com",
};

const originOf = (url: string | undefined): string | undefined => {
    if (url === undefined || !URL.canParse(url)) {
        return undefined;
    }
    const { protocol, origin } = new URL(url);
    return protocol === "https:" ? origin : undefined;
};

/** The site whose icon stands for a connection; undefined for one that has no site, or whose tile has its own logo. */
export const iconSite = (capability: Capability, connectors: ReadonlyMap<string, ResolvedContribution>): string | undefined => {
    if (capability.kind === "identity") {
        const domain = capability.config.email.split("@")[1]?.toLowerCase();
        return domain === undefined || domain === "" ? undefined : (MAIL_SITES[domain] ?? originOf(`https://${domain}`));
    }
    if (capability.kind !== "browser") {
        return undefined;
    }
    const spec = contributionFor(connectors, capability.kind, capability.config)?.spec;
    return spec === undefined || spec.catalog.logo !== undefined ? undefined : originOf(browserUrls(spec, capability.config)?.homeUrl);
};

const attribute = (tag: string, name: string): string | undefined => {
    const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
    return (match?.[1] ?? match?.[2] ?? match?.[3])?.replaceAll("&amp;", "&").trim();
};

// An app icon first: drawn on its own ground, it reads on a light tile and a dark one, where a favicon is often one dark
// shape on nothing. Then the icon nearest the size wanted; an svg has no size and suits any.
const rankOf = (tag: string, rel: string): number => {
    const size = Number.parseInt(attribute(tag, "sizes") ?? "", 10);
    const svg = attribute(tag, "type") === "image/svg+xml";
    const off = Number.isNaN(size) ? (svg ? 0 : LISTED_PX) : Math.abs(size - LISTED_PX);
    return rel.includes("apple-touch-icon") ? off : 10_000 + off;
};

/** The icons a page names, best for a tile first, then its site's /favicon.ico, which most sites answer unnamed. */
export const iconAddresses = (html: string, site: string): string[] => {
    const named = [...html.matchAll(/<link\b[^>]*>/gi)]
        .map(([tag]) => ({ tag, rel: attribute(tag, "rel")?.toLowerCase().split(/\s+/) ?? [], href: attribute(tag, "href") }))
        .flatMap(({ tag, rel, href }) => {
            const icon = rel.some((word) => word === "icon" || word.startsWith("apple-touch-icon"));
            const url = icon && href !== undefined && URL.canParse(href, `${site}/`) ? new URL(href, `${site}/`) : undefined;
            return url?.protocol === "https:" ? [{ url: url.href, rank: rankOf(tag, rel.join(" ")) }] : [];
        })
        .toSorted((left, right) => left.rank - right.rank)
        .slice(0, MAX_LISTED);
    return [...new Set([...named.map(({ url }) => url), `${site}/favicon.ico`])];
};

const readIcon = (bytes: Uint8Array): string | undefined => iconDataUrl(bytes, MAX_ICON_BYTES, WANTED_PX);

/** The bytes of the first of a site's icons a tile can draw; undefined when it has none, or answers too late. */
const fetchSiteIcon = async (site: string, request: OAuthFetch): Promise<Uint8Array | undefined> => {
    const signal = AbortSignal.timeout(SITE_TIMEOUT_MS);
    const get = async (url: string, accept: string): Promise<Response | undefined> => {
        try {
            const response = await request(url, { signal, headers: { accept, "user-agent": "Mozilla/5.0 (compatible)" } });
            return response.ok ? response : undefined;
        } catch {
            // allow(silent-catch): a page that refuses or is too long still leaves /favicon.ico, and no icon is the glyph.
            return undefined;
        }
    };
    const page = await get(`${site}/`, "text/html");
    for (const address of iconAddresses((await page?.text()) ?? "", site)) {
        const answer = await get(address, "image/*");
        const bytes = answer === undefined ? undefined : new Uint8Array(await answer.arrayBuffer());
        if (bytes !== undefined && readIcon(bytes) !== undefined) {
            return bytes;
        }
    }
    return undefined;
};

// By site, for the daemon's life; a site with none is asked again after a while (favicons.ts).
const cache = new FaviconCache(undefined, undefined, readIcon);

// The guard an MCP sign-in's addresses go through, for its rules on where a request may lead: https at every hop, and a
// public site never leading the daemon onto the owner's network, by a redirect or by an icon address its page names. Held
// to the site, not to each address asked, or a private address would vouch for itself.
const guardedFor = (site: string): OAuthFetch => secureOAuthFetch({ resource: site, deadlineMs: SITE_TIMEOUT_MS });

/** Every icon found for these connections, each with the connections it stands for. */
export const connectionIcons = async (
    capabilities: readonly Capability[],
    connectors: ReadonlyMap<string, ResolvedContribution>,
    { icons = cache, requestFor = guardedFor }: { readonly icons?: FaviconCache; readonly requestFor?: (site: string) => OAuthFetch } = {},
): Promise<CapabilityIcons["icons"]> => {
    const bySite = Map.groupBy(
        capabilities.flatMap((capability) => {
            const site = iconSite(capability, connectors);
            return site === undefined ? [] : [{ id: capability.id, site }];
        }),
        ({ site }) => site,
    );
    const found = await Promise.all(
        [...bySite].map(async ([site, held]) => ({
            icon: await icons.get(site, (address) => fetchSiteIcon(address, requestFor(address))),
            connections: held.map(({ id }) => id),
        })),
    );
    return found.flatMap(({ icon, connections }) => (icon === undefined ? [] : [{ icon, connections }]));
};
