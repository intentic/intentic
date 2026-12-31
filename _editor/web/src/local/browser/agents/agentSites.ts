import type { LocalBrowserAgents, LocalBrowserOtherAccount } from "../../../app/environments/localHost";

// The sites agents may work on, as the browser's card on them lists them.

/** `unsaid` where nothing was said of a site and this computer's own agents may be at work there: neither off nor allowed. */
export type AgentMode = `off` | `read` | `act` | `unsaid`;

export interface AgentSite {
    /** The page's own origin, `https://github.com`; signed in to with another account it is a site of its own, called by that
     *  account too: `https://github.com #3 Work` (the app's browser/accounts.rs). */
    readonly site: string;
    readonly mode: AgentMode;
}

// The hosts no agent is let work on (the app's browser/agent_access.rs `never`): Intentic's own pages, which have agents of
// their own, and a paired sandbox's.
const own = (host: string): boolean => host === `intentic.dev` || host.endsWith(`.intentic.dev`);

/** The site an address is on, signed in to with `account`; none where agents have nothing to be let do. */
export const siteOf = (
    url: string | undefined,
    sandboxes: readonly { readonly url: string }[] = [],
    account?: Pick<LocalBrowserOtherAccount, `id` | `name`>,
): string | undefined => {
    if (url === undefined || !URL.canParse(url)) {
        return undefined;
    }
    const { protocol, origin, hostname } = new URL(url);
    const theirs = sandboxes.some((sandbox) => new URL(sandbox.url).origin === origin);
    if (!/^https?:$/.test(protocol) || own(hostname) || theirs) {
        return undefined;
    }
    return account === undefined ? origin : `${origin} #${account.id} ${account.name}`;
};

/** A site as a person says it: its scheme only where it is not the usual one, and its account only where that is not. */
export const shownSite = (site: string): string => site.replace(/^https:\/\//, ``).replace(/ #\d+ (.+)$/su, ` ($1)`);

/** A page's address, said the same way; a site's own front page is the site. */
export const shownAddress = (url: string): string => shownSite(url.replace(/^(\w+:\/\/[^/]+)\/$/, `$1`));

/** The page in front first, allowed or not, then every other site that is, by name. */
export const agentSites = (agents: Pick<LocalBrowserAgents, `sites` | `device` | `off`>, here: string | undefined): readonly AgentSite[] => {
    const others = Object.entries(agents.sites)
        .filter(([site]) => site !== here)
        .map(([site, mode]): AgentSite => ({ site, mode }))
        .toSorted((a, b) => shownSite(a.site).localeCompare(shownSite(b.site)));
    if (here === undefined) {
        return others;
    }
    const unsaid = agents.device === true && !agents.off?.includes(here) ? `unsaid` : `off`;
    return [{ site: here, mode: agents.sites[here] ?? unsaid }, ...others];
};
