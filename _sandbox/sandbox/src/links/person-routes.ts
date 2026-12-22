import { type PersonReach, reachAs } from "../account-routing/person-contact.js";
import { peopleFor } from "../account-routing/who-asks.js";
import type { Services } from "../composition.js";

// HANDING WORK ON AS A PERSON, off the daemon's services (2026-11-24, docs/architecture/account-routing.md). Only a
// conversation that may hand work on gets here (its supervisor, the links gate), and the conversation is the one its
// turn stamp proved. It goes as the one person it acts for (who-asks.ts peopleFor, the owner when its chain names
// nobody), over their own contact in the sandbox they mean; a conversation several people share hands nothing on as any
// of them, since none of them alone asked.

const SEVERAL =
    "This conversation acts for several people, so it cannot hand work on as any one of them.";

/** The person's contact for `sandbox`, the card now asking them for one, or why it goes nowhere. */
export type ReachAsPerson = (conversationId: string, sandbox: string) => Promise<PersonReach>;

export const personRoutesOf =
    (services: () => Services): ReachAsPerson =>
    async (conversationId, sandbox) => {
        const chain = peopleFor(services(), conversationId);
        const people = chain.length > 0 ? chain : [(await services().ownerEmail())?.toLowerCase()].filter((email) => email !== undefined);
        const [person, ...rest] = people;
        if (person === undefined) {
            return { refused: "Nobody signs in to this sandbox, so there is no person to hand work on as." };
        }
        return rest.length > 0 ? { refused: SEVERAL } : reachAs(services(), { conversationId, person, sandbox, scope: "task" });
    };
