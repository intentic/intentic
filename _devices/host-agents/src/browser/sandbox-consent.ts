import { type WebExtScopes, webextSwitchedOff, type WebExtSwitch } from "@intentic/sandbox-contract/webext";
import type { AppForSandboxes, Look, Need, Tab } from "./app.js";
import { type Leave, NOT_A_PAGE, type Question, Refused, titleOf } from "./consent.js";
import { accountOf, shownSite } from "./site.js";

// WHAT A SANDBOX'S AGENT WAS LET DO. Its conversation is in the sandbox, so no card of this computer's can be drawn there:
// the person is asked in the browser itself, and there a yes is about the site and stands, in the list every agent here is
// held to, until they take it back. So a tool does not ask on its own way in, as it does for an agent of this computer: a
// site nobody allowed is refused with what to call, and `ask_access` is the one question about a site.
//
// The switches on the sandbox's card narrow this and never widen it: "never ask" there does not stop this browser from
// asking about money, passwords and deletion.

// With which account to ask: a yes to a site is to the one it was asked about.
const asking = (account: string | null | undefined): string => (account == null ? `ask_access` : `ask_access with account "${account}"`);

export const notAllowed = (site: string): string =>
    `Not allowed on ${shownSite(site)}. Call ${asking(accountOf(site))}, giving a plain reason: the person allows it in their browser, or does not.`;
export const readOnly = (site: string): string =>
    `${shownSite(site)} is allowed for reading only. Call ${asking(accountOf(site))} and say what you need to do there: the person can let you click and type as well.`;
const theirs = ({ account }: Tab): string =>
    `You have not been let read that page: it is one the person has open. Ask them which site it is, then call ${asking(account)} for it.`;
const NOBODY = `Nobody answered in the Intentic app's browser on the person's computer, so nothing was done and the question is gone. Tell them what you are waiting for, and make the call again once they are there.`;

/** Refuses what the sandbox's card has switched off. */
export const switchedOn = (scopes: WebExtScopes, needs: readonly WebExtSwitch[]): void => {
    for (const scope of needs) {
        if (scopes[scope] !== `on`) {
            throw new Refused(webextSwitchedOff(scope));
        }
    }
};

export const sandboxLeave = (from: {
    readonly sandbox: string;
    readonly app: Pick<AppForSandboxes, `askDeed`>;
    readonly scopes: () => WebExtScopes;
    // The tabs its agents opened: only of those is it said which site they are on.
    readonly mine: ReadonlySet<number>;
}): Leave => {
    const allowed = (look: Look, site: string, need: Need): boolean => look.sites[site] === `act` || (need === `read` && look.sites[site] === `read`);
    return {
        // Where the card has every action asked about, none is covered.
        covers: (look, site, need) => allowed(look, site, need) && !(need === `act` && from.scopes().confirm === `always`),
        readable: (look, tab) => tab.site !== null && allowed(look, tab.site, `read`),
        // A yes is to a site here, and is in what the browser answers with: there is no page allowed once to remember.
        showed: () => undefined,
        read: async (look: Look, tab: Tab) => {
            if (tab.site === null) {
                throw new Refused(NOT_A_PAGE);
            }
            if (!allowed(look, tab.site, `read`)) {
                throw new Refused(from.mine.has(tab.id) ? notAllowed(tab.site) : theirs(tab));
            }
            return tab.site;
        },
        ask: async (look: Look, { site, need, deed, about }: Question) => {
            if (!allowed(look, site, need)) {
                throw new Refused(allowed(look, site, `read`) ? readOnly(site) : notAllowed(site));
            }
            const answer = await from.app.askDeed({ sandbox: from.sandbox, site, about: about ?? site, deed });
            if (answer === `waiting`) {
                throw new Refused(NOBODY);
            }
            if (answer === `no`) {
                throw new Refused(`The person said no: ${titleOf(deed, site)}. Do not try another way round it; go on without it.`);
            }
        },
    };
};
