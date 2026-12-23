import type { LocalBrowserAgents } from "../../../app/environments/localHost";

// The sites agents may work on, as the browser's card on them lists them.

export type AgentMode = `off` | `read` | `act`;

export interface AgentSite {
    /** The page's own origin, `https://github.com`. */
    readonly site: string;
    readonly mode: AgentMode;
}

// The hosts no agent is let work on (the app's browser/agent_access.rs `never`): Intentic's own pages, which have agents of
// their own, and a paired sandbox's.
const own = (host: string): boolean => host === `intentic.dev` || host.endsWith(`.intentic.dev`);

/** The site an address is on; none where agents have nothing to be let do. */
export const siteOf = (url: string | undefined, sandboxes: readonly { readonly url: string }[] = []): string | undefined => {
    if (url === undefined || !URL.canParse(url)) {
        return undefined;
    }
    const { protocol, origin, hostname } = new URL(url);
    const theirs = sandboxes.some((sandbox) => new URL(sandbox.url).origin === origin);
    return /^https?:$/.test(protocol) && !own(hostname) && !theirs ? origin : undefined;
};

/** A site as a person says it: its scheme only where it is not the usual one. */
export const shownSite = (site: string): string => site.replace(/^https:\/\//, ``);

/** A page's address, said the same way; a site's own front page is the site. */
export const shownAddress = (url: string): string => shownSite(url.replace(/^(\w+:\/\/[^/]+)\/$/, `$1`));

/** The page in front first, allowed or not, then every other site that is, by name. */
export const agentSites = (agents: Pick<LocalBrowserAgents, `sites`>, here: string | undefined): readonly AgentSite[] => {
    const others = Object.entries(agents.sites)
        .filter(([site]) => site !== here)
        .map(([site, mode]): AgentSite => ({ site, mode }))
        .toSorted((a, b) => shownSite(a.site).localeCompare(shownSite(b.site)));
    return here === undefined ? others : [{ site: here, mode: agents.sites[here] ?? `off` }, ...others];
};
