import { type S2sFollow, type S2sFollows, type S2sFollowSet, S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { refuse } from "@intentic/contract-serve";
import { FEATURED_AGENT_ID } from "../../fixture/fleet";
import { DEMO_DAEMON_ORIGIN } from "../../transport";
import { DEMO_USER } from "../../world/account";
import { pushDomains } from "../machine/machineKit";
import { contactOf } from "./s2sContacts";

// The chats here that follow a contact, as the daemon keeps them (history/s2s/follows.json): the agent on the pricing page
// hears everything the research sandbox sends, for the churn figures its change is judged by.

const SHOP = new URL(DEMO_DAEMON_ORIGIN);
const DAY = 24 * 60 * 60_000;

let follows: readonly S2sFollow[] = [
    {
        id: `f-churn`,
        contact: `research`,
        chat: FEATURED_AGENT_ID,
        ask: `Line its churn numbers up with the pricing change, and tell me if Pro moves again.`,
        by: { kind: `person`, email: DEMO_USER.email },
        createdAt: Date.now() - 3 * DAY,
    },
];

export const followsList = (): S2sFollows => ({ follows: [...follows] });

/** Again for the same chat and the same contact or thread replaces what it is to do. */
export const followContact = ({ contact, thread, ask, chat }: S2sFollowSet): S2sFollow => {
    const held = contactOf(SHOP, contact);
    const grants = S2sGrantsSchema.parse(held.grants);
    if (chat === undefined || held.state !== `accepted` || !grants.message || grants.chats === `off`) {
        return refuse(`The messages of ${held.name} reach no chat here: a person allows it on the contact, in Contacts.`, 409);
    }
    const same = follows.find((each) => each.contact === contact && each.chat === chat && each.thread === thread);
    const made: S2sFollow = {
        id: same?.id ?? `f-${crypto.randomUUID().slice(0, 8)}`,
        contact,
        ...(thread === undefined ? {} : { thread }),
        ...(ask === undefined ? {} : { ask }),
        chat,
        by: { kind: `person`, email: DEMO_USER.email },
        createdAt: same?.createdAt ?? Date.now(),
    };
    follows = same === undefined ? [...follows, made] : follows.map((each) => (each === same ? made : each));
    pushDomains(`messages`);
    return made;
};

export const unfollowContact = (id: string): { ok: true } => {
    follows = follows.filter((each) => each.id !== id);
    pushDomains(`messages`);
    return { ok: true };
};
