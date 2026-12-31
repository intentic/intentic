import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { scopeRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import { chatsGranted, type S2sChatsGrant, type S2sHeardBy } from "@intentic/sandbox-contract/schemas/s2s";
import type { Reach } from "../../auth/actor.js";
import type { Caller } from "../../auth/auth.js";
import { provenanceOf, theirs, visibleTo } from "../../auth/fleet-scope.js";
import type { Services } from "../../composition.js";
import type { PersistedAgent } from "../../conversations/registry/agents-store.js";
import { conversationTaintSource } from "../../guard/turn-taint.js";
import { spokenBy } from "../../seams/turn-speaker.js";
import { fileStartWindow, turnStartsDocument } from "../../store/start-window.js";
import { mayUse, turnAskerOf } from "../askers.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import { askerDepsOf } from "../s2s-wiring.js";

// A CONTACT'S WORDS INTO A CHAT HERE, the chats' side of it: which one a contact may name, which may hear one, and how the
// words land. They land as a message between two chats of this sandbox does (conversations/recall/fleet-message.ts): said
// into a running turn, opening one in an idle chat, or queued behind a turn that takes no words. Always as another sandbox's
// words, which taint the turn. Until 2026-12-31 only a person's contact could name a chat, only a running one took the words,
// and an answer to a chat's own message was filed and heard by nobody.

// Two sandboxes answering each other spend real money with nobody asking, so each contact gets an hourly budget of turns it
// may start here, kept on disk; words into a running turn cost nothing and are not counted.
const TURNS_PER_HOUR = 20;

export type Landed = Pick<S2sHeardBy, "how" | "reason">;

export interface ChatDoors {
    // Why a contact may not name this chat, in words for the sender; undefined when it may. `as` is the person a person's
    // contact speaks for, `wrote` whether the chat ever wrote to it.
    readonly refusal: (contact: ContactRow, chat: string, as: Caller | undefined, wrote: () => Promise<boolean>) => Promise<string | undefined>;
    // Whether the people this chat acts for may read the contact's messages, so may have them said into it.
    readonly mayHear: (contact: ContactRow, chat: string) => Promise<boolean>;
    // Whether a person is shown this chat, so may have it follow one.
    readonly shownTo: (person: Reach, chat: string) => boolean;
    // `gone`, or whether a chat is off the board.
    readonly standing: (chat: string) => "open" | "archived" | "gone";
    readonly say: (contact: ContactRow, chat: string, text: string) => Promise<Landed>;
}

const nameOf = (contact: ContactRow): string => contact.name ?? contact.document.name;

/** What a turn took in when a contact's message was said into it: whose words, for its cards and for what may go back there. */
export const contactTaintSource = (contact: ContactRow): string => `a message from the sandbox "${nameOf(contact)}" (${contact.address})`;

/**
 * Whether a chat's send to this contact only answers it: what first brought outside content into its live turn is that
 * contact's own message, and a person signed in to both sandboxes made the contact. Then the outside content is not weighed
 * against the send (s2s/messages/send-guard.ts `toOrigin`), as a task's files going back are not: under Comfort every answer
 * between two sandboxes of one owner would wait for a yes. Another owner's contact still waits for it.
 */
export const answersItsContact = (conversationId: string, contact: ContactRow): boolean =>
    contact.origin === "paired" && conversationTaintSource(conversationId) === contactTaintSource(contact);

const NO_CHAT = "this contact's messages reach no chat here";

// One a contact may name without its having written to it: on the board, private to nobody, and no member's home.
const nameable = (entry: PersistedAgent | undefined): boolean =>
    entry !== undefined && entry.archivedAt === undefined && entry.seal === undefined && entry.identity.home === undefined;

const TO_MESSAGES = "send it without a chat, and it waits in Contacts";
const NOT_NAMED = {
    off: () => NO_CHAT,
    replies: (chat: string) => `this contact reaches only the chats here that wrote to it, and ${chat} is none of them`,
    named: (chat: string) => `there is no chat ${chat} here that it may name`,
} as const satisfies Record<S2sChatsGrant, (chat: string) => string>;

// Worded the same whether there is no such chat or it is none of the contact's, so naming ids tells nobody what is here.
const sandboxRefusal = async (contact: ContactRow, chat: string, entry: PersistedAgent | undefined, wrote: () => Promise<boolean>): Promise<string | undefined> => {
    const grant = chatsGranted(contact.grants);
    if (grant !== "off" && entry !== undefined && (await wrote())) {
        return entry.archivedAt === undefined ? undefined : `the chat ${chat} is archived here: ${TO_MESSAGES}`;
    }
    if (grant === "named" && nameable(entry)) {
        return undefined;
    }
    return `${NOT_NAMED[grant](chat)}: ${TO_MESSAGES}`;
};

const personRefusal = (person: Caller, contact: ContactRow, chat: string, entry: PersistedAgent | undefined): string | undefined => {
    const below = scopeRefusal(person, "drop", { wake: true });
    if (below !== undefined) {
        return `${person.email} may not do that here: ${below.error}`;
    }
    if (chatsGranted(contact.grants) === "off") {
        return `${NO_CHAT}: ${TO_MESSAGES}`;
    }
    const provenance = entry === undefined || entry.archivedAt !== undefined ? undefined : provenanceOf(entry);
    return provenance !== undefined && theirs(person, provenance) && visibleTo(person, provenance)
        ? undefined
        : `${person.email} has no chat ${chat} of their own here: ${TO_MESSAGES}`;
};

type ChatServices = Pick<Services, "agents" | "turns" | "members" | "ownerEmail" | "config" | "logger">;

export const chatDoorsOf = (services: () => ChatServices): ChatDoors => ({
    refusal: async (contact, chat, as, wrote) => {
        const entry = services().agents.entry(chat);
        if (contact.scope.kind === "sandbox") {
            return sandboxRefusal(contact, chat, entry, wrote);
        }
        return as === undefined ? `${contact.scope.person} is no longer on this sandbox` : personRefusal(as, contact, chat, entry);
    },
    mayHear: async (contact, chat) => mayUse(await turnAskerOf(askerDepsOf(services()), chat), contact.scope),
    shownTo: (person, chat) => {
        const entry = services().agents.entry(chat);
        return entry !== undefined && entry.archivedAt === undefined && visibleTo(person, provenanceOf(entry));
    },
    standing: (chat) => {
        const entry = services().agents.entry(chat);
        return entry === undefined ? "gone" : entry.archivedAt === undefined ? "open" : "archived";
    },
    say: async (contact, chat, text) => {
        const { agents, turns, config, logger } = services();
        const entry = agents.entry(chat);
        if (entry === undefined || entry.archivedAt !== undefined) {
            return { how: "held", reason: entry === undefined ? "the chat is no longer here" : "the chat is archived" };
        }
        const outside = contactTaintSource(contact);
        if ((await turns.steer(chat, { text, voice: "agent", outside })) === true) {
            return { how: "steered" };
        }
        const starts = fileStartWindow(join(config.historyRoot, turnStartsDocument.path));
        if (!(await starts.spend(`contact-chats:${contact.id}`, TURNS_PER_HOUR, Date.now()))) {
            return { how: "held", reason: `its messages started ${TURNS_PER_HOUR} turns here within the hour, which is the most they may` };
        }
        const receipt = await turns.say({
            voice: "agent",
            outside,
            turn: {
                ...agents.profile(chat),
                conversationId: chat,
                prompt: text,
                messageId: randomUUID(),
                // Nobody is watching it, as nobody is a contact's task (links/link-tasks.ts turnOf).
                unattended: true,
                ...spokenBy({ kind: "program", token: `${nameOf(contact)} (contact)` }),
            },
        });
        if ("delivered" in receipt) {
            logger.info({ contact: contact.id, conversation: chat, delivered: receipt.delivered }, "s2s: a contact's message was said into a chat");
            return { how: receipt.delivered };
        }
        return { how: "held", reason: ("invalid" in receipt ? receipt.invalid : receipt.why).slice(0, 500) };
    },
});
