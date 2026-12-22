import type { LocalBrowserAgents } from "../../app/environments/localHost";

// The sites agents may work on, as the browser's card on them lists them.

export type AgentMode = `off` | `read` | `act`;

export interface AgentSite {
    /** The page's own origin, `https://github.com`. */
    readonly site: string;
    readonly mode: AgentMode;
}

// The hosts no agent is let work on (the app's browser/agents.rs `own`): Intentic's own pages, which have agents of their own.
const own = (host: string): boolean => host === `intentic.dev` || host.endsWith(`.intentic.dev`);

/** The site an address is on; none where agents have nothing to be let do. */
export const siteOf = (url: string | undefined): string | undefined => {
    if (url === undefined || !URL.canParse(url)) {
        return undefined;
    }
    const { protocol, origin, hostname } = new URL(url);
    return /^https?:$/.test(protocol) && !own(hostname) ? origin : undefined;
};

/** A site as a person says it: its scheme only where it is not the usual one. */
export const shownSite = (site: string): string => site.replace(/^https:\/\//, ``);

/** The page in front first, allowed or not, then every other site that is, by name. */
export const agentSites = (agents: LocalBrowserAgents, here: string | undefined): readonly AgentSite[] => {
    const others = Object.entries(agents.sites)
        .filter(([site]) => site !== here)
        .map(([site, mode]): AgentSite => ({ site, mode }))
        .toSorted((a, b) => shownSite(a.site).localeCompare(shownSite(b.site)));
    return here === undefined ? others : [{ site: here, mode: agents.sites[here] ?? `off` }, ...others];
};
