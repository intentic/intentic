import { type ParameterRef, serviceOf } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import type { Services } from "../composition.js";

/* WHO THE SANDBOX ITSELF KNOWS WORKS HERE (2026-12-24): its owner and members by e-mail, and every sender an automation's
   rules name. Beside what a service vouches for on the input (its `trusted`). An agent cannot block any of them. */

// The names whose value is an e-mail address, and those whose value is the domain of one: a colleague of whoever works here
// is most often at theirs.
const MAIL: ReadonlySet<string> = new Set(["mail.address", "mail.claimed-address"]);
const MAIL_DOMAIN: ReadonlySet<string> = new Set(["mail.domain", "mail.claimed-domain"]);
const domainOf = (address: string): string => address.slice(address.lastIndexOf("@") + 1);
// Listener providers whose sender rules name a forge login, which an account's number only shows.
const FORGE_ACCOUNTS: ReadonlySet<string> = new Set(["github.account", "gitlab.account"]);
const FORGE_PROVIDER = "forge";

export const worksHere = async (
    services: Pick<Services, "automations" | "members" | "ownerEmail">,
    { name, value, shown }: ParameterRef & { readonly shown?: string | undefined },
): Promise<string | undefined> => {
    const mail = MAIL.has(name);
    const domain = MAIL_DOMAIN.has(name);
    if (mail || domain) {
        const theirs = (address: string | undefined): boolean => address !== undefined && (domain ? domainOf(address) : address).toLowerCase() === value.toLowerCase();
        if (theirs(await services.ownerEmail())) {
            return domain ? "the owner of this sandbox is at that domain" : "the owner of this sandbox";
        }
        if ((await services.members.list()).some(({ email }) => theirs(email))) {
            return domain ? "a member of this sandbox is at that domain" : "a member of this sandbox";
        }
    }
    const forge = FORGE_ACCOUNTS.has(name);
    if (!mail && !forge && !name.endsWith(".sender")) {
        return undefined;
    }
    const known = (forge ? (shown ?? "") : value).toLowerCase();
    const rule = (await services.automations.list()).find(
        ({ trigger, senders }) =>
            trigger.kind === "listener" &&
            // A mail address is one name on every mailbox.
            (mail || trigger.provider === (forge ? FORGE_PROVIDER : serviceOf(name))) &&
            senders?.rules.some(({ ids }) => ids?.some((id) => id.toLowerCase() === known) === true) === true,
    );
    return rule === undefined ? undefined : `the automation "${rule.id}" has a rule for them`;
};
