import { z } from "zod";

// AGENTS IN THE SANDBOX'S BROWSER ON THE OWNER'S SCREEN (2026-12-08): the sites the owner lets this sandbox's agents use
// in the browser it shows there (bin/on-screen, `_on-screen-<browser>` profiles), which holds whatever they sign into there:
// their bank, their mail. Off until the owner names a site. The daemon enforces it on the agent's tool path: its
// `browser_connect` reaches that browser only through a site-filtering DevTools proxy (the daemon's
// browser/tools/apps/site-filter-proxy.ts). A consent gate on the agent's tools, not a containment boundary: agents run
// as root in the same container as the profile.

// A site is a host as the owner names it, lowercased, with no scheme, port, path or leading "www.": "github.com" covers
// github.com and every subdomain of it (docs.github.com), never "github.com.example" or "notgithub.com". A registrable
// domain is what the owner should name; nothing here knows the public-suffix list, so "co.uk" would cover every .co.uk
// site, and the card says to name the site itself.
const HOST_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** The site `input` names ("https://www.GitHub.com/x" → "github.com"), or undefined when it names none: an empty or
 * malformed host, or a bare top-level label ("com"). `localhost` and an IPv4 address are sites of their own. */
export const screenBrowserSite = (input: string): string | undefined => {
    const text = input.trim().toLowerCase();
    if (text === "") {
        return undefined;
    }
    const parsed = URL.parse(/^[a-z][a-z\d+.-]*:\/\//.test(text) ? text : `https://${text}`);
    if (parsed === null || parsed.hostname === "" || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
        return undefined;
    }
    const host = parsed.hostname.replace(/\.$/, "").replace(/^www\./, "");
    if (host === "localhost" || IPV4.test(host)) {
        return host;
    }
    const labels = host.split(".");
    return labels.length >= 2 && labels.every((label) => HOST_LABEL.test(label)) && !/^\d+$/.test(labels.at(-1) ?? "") ? host : undefined;
};

/** Whether `host` (a URL's hostname) is `site` or under it. */
export const siteCovers = (site: string, host: string): boolean => {
    const bare = host.toLowerCase().replace(/\.$/, "");
    return bare === site || bare.endsWith(`.${site}`);
};

export const ScreenBrowserSiteSchema = z.object({
    site: z.string().min(1).max(253),
    // When the owner allowed it, ISO 8601.
    addedAt: z.string(),
});
export type ScreenBrowserSite = z.infer<typeof ScreenBrowserSiteSchema>;

export const ScreenBrowserAccessSchema = z.object({
    // Every agent kept out of the browser, whatever the sites say; the sites are kept for when the owner resumes.
    paused: z.boolean(),
    sites: z.array(ScreenBrowserSiteSchema),
});
export type ScreenBrowserAccess = z.infer<typeof ScreenBrowserAccessSchema>;

export const NO_SCREEN_BROWSER_ACCESS: ScreenBrowserAccess = { paused: false, sites: [] };

// What the owner's page reads: the stored choice, and whether there is a browser it is about.
export const ScreenBrowserAnswerSchema = ScreenBrowserAccessSchema.extend({
    // (2026-12-23) Whether this sandbox ever opened a browser on the owner's screen. Until it has, no agent can meet the
    // list, and the page says nothing about it: "agents cannot use your browser" read as the owner's Chrome, or the
    // agents' own. Absent from a daemon before this field, which cannot say.
    opened: z.boolean().optional(),
});
export type ScreenBrowserAnswer = z.infer<typeof ScreenBrowserAnswerSchema>;

// The owner's whole choice: the sites as they want them now (each spelled however they typed it, read through
// screenBrowserSite) and whether agents are paused. The daemon keeps each kept site's addedAt.
export const ScreenBrowserAccessWriteSchema = z.object({
    paused: z.boolean(),
    sites: z
        .array(
            z
                .string()
                .max(2_000)
                .refine((site) => screenBrowserSite(site) !== undefined, "a site's host, such as github.com"),
        )
        .max(200),
});
export type ScreenBrowserAccessWrite = z.infer<typeof ScreenBrowserAccessWriteSchema>;
