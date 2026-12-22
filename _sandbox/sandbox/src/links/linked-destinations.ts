import type { Capability, LinkConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { TurnStanding } from "../conversations/actor/turn-standing.js";
import type { ContactRow } from "../s2s/contacts/contacts-store.js";
import type { LinkTarget } from "../sandboxes/link-client.js";
import type { StoredChild } from "./linked-children-store.js";
import type { ReachAsPerson } from "./person-routes.js";

/* WHERE A HANDED-OVER TASK GOES WHEN NO CONTACT HAS THE NAME (contact-children.ts looks there first): an older sandbox's
 * link card (its address and token), or a sandbox the person this conversation acts for is in, over their own contact
 * there (account-routing/person-contact.ts), which their card asks for the first time. */

export type LinkCard = Extract<Capability, { kind: "link" }>;

export const isLinkCard = (capability: Capability): capability is LinkCard => capability.kind === "link";

export const sandboxNameOf = (card: { readonly id: string; readonly config: LinkConfig }): string => card.config.name ?? card.id;

export interface DestinationDeps {
    readonly capabilities: () => Promise<readonly Capability[]>;
    readonly standingOf: (conversationId: string) => TurnStanding | undefined;
    // Off the daemon's services (person-routes.ts); absent, only link cards and contacts take tasks.
    readonly reachAsPerson?: ReachAsPerson | undefined;
}

// What a child's record says about where it went.
export type Filed = Pick<StoredChild, "link" | "url" | "sandbox" | "sandboxId">;

// Where a new task goes, or why it goes nowhere: `open` names the need now asking the person for their contact.
export type Destination =
    | { readonly target: LinkTarget; readonly filed: Filed }
    | { readonly contact: ContactRow }
    | { readonly refused: string; readonly open?: string };

// compat(daemon<1.437.0): the link cards here and below; only personDestination stays.
// The card a task went through: by its name, else by its address, which a rename leaves alone.
const cardFor = async (deps: Pick<DestinationDeps, "capabilities">, link: string, url?: string): Promise<LinkCard | undefined> => {
    const cards = (await deps.capabilities()).filter(isLinkCard);
    return cards.find((card) => card.id === link) ?? (url === undefined ? undefined : cards.find((card) => card.config.url === url));
};

const cardTarget = (card: LinkCard): LinkTarget => ({ id: card.id, config: card.config });

// Why no link card answers to a name: none here at all, or the names there are.
const noCard = async (deps: Pick<DestinationDeps, "capabilities">, to: string): Promise<string> => {
    const names = (await deps.capabilities()).filter(isLinkCard).map((entry) => entry.id);
    return names.length === 0
        ? `No contact is called "${to}" here (\`contacts\` lists them), and no older sandbox is linked. A new contact is a person's: \`contacts add <address or own sandbox>\`.`
        : `No contact is called "${to}" here (\`contacts\` lists them), nor any older sandbox. Linked here: ${names.join(", ")}.`;
};

/** A sandbox the person this conversation acts for is in, over their contact there; their card when they have none. */
export const personDestination = async (deps: DestinationDeps, conversationId: string, to: string): Promise<Destination> => {
    const reached = await deps.reachAsPerson?.(conversationId, to);
    if (reached === undefined) {
        return { refused: "This sandbox cannot hand work on as a person." };
    }
    return "asked" in reached ? { refused: reached.asked, open: reached.needId } : reached;
};

/**
 * Where a task goes when it names no contact and no carrier (2026-12-19, `contacts task`): an older sandbox's link card
 * by that name, if this turn may hand work to it, else a sandbox the person this conversation acts for is in, as them. A
 * name that is neither says both whys.
 */
export const cardOrPersonDestination = async (deps: DestinationDeps, conversationId: string, to: string): Promise<Destination> => {
    const card = await cardFor(deps, to);
    if (card !== undefined) {
        const standing = deps.standingOf(conversationId);
        return standing !== undefined && !standing.granted.includes(card.id)
            ? { refused: `This conversation's turn was not given the "${card.id}" link: its role or the people it works for leave it out.` }
            : { target: cardTarget(card), filed: { link: card.id, url: card.config.url, sandbox: sandboxNameOf(card), sandboxId: card.config.sandboxId } };
    }
    if (deps.reachAsPerson === undefined) {
        return { refused: await noCard(deps, to) };
    }
    const asPerson = await personDestination(deps, conversationId, to);
    if (!("refused" in asPerson) || asPerson.open !== undefined) {
        return asPerson;
    }
    return { refused: `${await noCard(deps, to)} Nor could it go as the person this conversation acts for: ${asPerson.refused}` };
};

/**
 * How a filed task is reached now: over its link card, or why nothing reaches it any more. One handed over as a person
 * before 2026-12-21 (`via: "person"`) went over a pairing this build no longer routes by.
 */
export const targetFor = async (deps: Pick<DestinationDeps, "capabilities">, stored: StoredChild): Promise<{ readonly target: LinkTarget } | { readonly gone: string }> => {
    if (stored.via === "person") {
        return { gone: `It was handed to "${stored.sandbox}" the way sandboxes from before contacts take tasks, which this sandbox does no more` };
    }
    const card = await cardFor(deps, stored.link, stored.url);
    return card === undefined ? { gone: `The link card "${stored.link}" was removed here` } : { target: cardTarget(card) };
};
