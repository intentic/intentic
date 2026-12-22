import type { ContactRow } from "../s2s/contacts/contacts-store.js";
import type { ReachAsPerson } from "./person-routes.js";

/* WHERE A HANDED-OVER TASK GOES WHEN NO CONTACT HAS THE NAME (contact-children.ts looks there first): a sandbox the person
 * this conversation acts for is in, over their own contact there (account-routing/person-contact.ts), which their card
 * asks for the first time. */

export interface DestinationDeps {
    // Off the daemon's services (person-routes.ts); absent, only contacts take tasks.
    readonly reachAsPerson?: ReachAsPerson | undefined;
}

// Where a new task goes, or why it goes nowhere: `open` names the need now asking the person for their contact.
export type Destination = { readonly contact: ContactRow } | { readonly refused: string; readonly open?: string };

/** A sandbox the person this conversation acts for is in, over their contact there; their card when they have none. */
const personDestination = async (deps: DestinationDeps, conversationId: string, to: string): Promise<Destination> => {
    const reached = await deps.reachAsPerson?.(conversationId, to);
    if (reached === undefined) {
        return { refused: "This sandbox cannot hand work on as a person." };
    }
    return "asked" in reached ? { refused: reached.asked, open: reached.needId } : reached;
};

/**
 * Where a task goes when it names no contact this conversation may use: a sandbox the person it acts for is in, as them. A
 * name asked for without `via: "person"` that is neither says both whys.
 */
export const destinationAsPerson = async (deps: DestinationDeps, conversationId: string, ask: { readonly to: string; readonly via?: "person" | "contact" | undefined }): Promise<Destination> => {
    const asPerson = await personDestination(deps, conversationId, ask.to);
    if (ask.via === "person" || !("refused" in asPerson) || asPerson.open !== undefined) {
        return asPerson;
    }
    return {
        refused:
            `No contact is called "${ask.to}" here (\`contacts\` lists them; a new one is a person's: \`contacts add <address or own sandbox>\`). ` +
            `Nor could it go as the person this conversation acts for: ${asPerson.refused}`,
    };
};
