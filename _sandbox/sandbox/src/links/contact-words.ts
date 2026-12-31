import { chatsGranted, S2S_MESSAGE_TEXT_MAX, type S2sMessageSendOutcome } from "@intentic/sandbox-contract/schemas/s2s";
import { ORPCError } from "@orpc/server";
import type { ChildActionResult } from "../agent/subagents/children.js";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";
import { turnAskerOf } from "../s2s/askers.js";
import type { ContactRow } from "../s2s/contacts/contacts-store.js";
import { sendAs } from "../s2s/messages/asker-send.js";
import { sendGuardOf } from "../s2s/messages/send-guard.js";
import { askerDepsOf } from "../s2s/s2s-wiring.js";
import { type ContactSends, contactToWrite } from "./contact-children.js";
import { taskOfTurnIn } from "./contacts/task-of-turn.js";

// Words an agent's `send` has for a contact (agent/subagents/send-elsewhere.ts): the same message `contacts send` queues,
// through the same guardrail, said back as the tool answers. `<contact>/<chat>` says which chat over there they are for.

/** Undefined where no contact this conversation may use goes by that name. */
export type ContactWords = (conversationId: string, to: string, message: string) => Promise<ChildActionResult | undefined>;

// The contact a name means, and the chat over there after its last slash; a contact whose own name holds one is that contact.
const addressed = async (sends: ContactSends, conversationId: string, to: string) => {
    const whole = await contactToWrite(sends, conversationId, to);
    const cut = to.lastIndexOf("/");
    if (whole !== undefined || cut < 1 || cut === to.length - 1) {
        return { contact: whole };
    }
    return { contact: await contactToWrite(sends, conversationId, to.slice(0, cut)), chat: to.slice(cut + 1) };
};

const said = (outcome: S2sMessageSendOutcome, contact: ContactRow): ChildActionResult => {
    const name = contact.name ?? contact.document.name;
    switch (outcome.state) {
        case "refused":
            return { ok: false, message: `Not sent to "${name}": ${outcome.reason}` };
        case "asked":
            return { ok: true, note: `Held for a person: ${outcome.reason} (card ${outcome.needId}). It goes to "${name}" once they allow it: do not send it again.` };
        case "queued": {
            const heard = chatsGranted(contact.grants) === "off" ? "a reply waits" : "a reply is said into this conversation, and kept";
            const thread = `${heard} in thread ${outcome.thread} (\`messages show ${outcome.thread}\`)`;
            if (outcome.first?.state === "undelivered") {
                return { ok: false, message: `"${name}" did not take it: ${outcome.first.reason ?? "the other sandbox refused it"}` };
            }
            return outcome.first?.state === "sent"
                ? { ok: true, note: `Delivered to the contact "${name}", as a message to that sandbox: ${thread}.` }
                : { ok: true, note: `Queued for the contact "${name}", which has not answered yet: it is retried for a week by itself, so do not send it again; ${thread}.` };
        }
    }
};

export const contactWordsOf =
    (services: () => Services, sends: ContactSends): ContactWords =>
    async (conversationId, to, message) => {
        const { contact, chat } = await addressed(sends, conversationId, to);
        if (contact === undefined) {
            return undefined;
        }
        if ("refused" in contact) {
            return { ok: false, message: contact.refused };
        }
        if (message.length > S2S_MESSAGE_TEXT_MAX) {
            return { ok: false, message: `Nothing was sent: a message to a contact is at most ${S2S_MESSAGE_TEXT_MAX} characters, and this is ${message.length}. \`contacts send\` carries a file.` };
        }
        try {
            const whole = services();
            const asker = await turnAskerOf(askerDepsOf(whole), conversationId);
            const deps = { guard: sendGuardOf(whole), taskOf: taskOfTurnIn(whole) };
            return said(await sendAs(whole.s2s, deps, asker, { to: contact.id, text: message, files: [], ...opt("chat", chat) }), contact);
        } catch (error) {
            // The route's own refusals, thrown for a client: said here as the answer.
            if (error instanceof ORPCError) {
                return { ok: false, message: `Not sent to "${contact.name ?? contact.document.name}": ${error.message}` };
            }
            throw error;
        }
    };
