import { S2S_MESSAGE_TEXT_MAX, type S2sMessageSendOutcome } from "@intentic/sandbox-contract/schemas/s2s";
import { ORPCError } from "@orpc/server";
import type { ChildActionResult } from "../agent/subagents/children.js";
import type { Services } from "../composition.js";
import { turnAskerOf } from "../s2s/askers.js";
import { sendAs } from "../s2s/messages/asker-send.js";
import { sendGuardOf } from "../s2s/messages/send-guard.js";
import { askerDepsOf } from "../s2s/s2s-wiring.js";
import { type ContactSends, contactToWrite } from "./contact-children.js";
import { taskOfTurnIn } from "./contacts/task-of-turn.js";

// Words an agent's `send` has for a contact (agent/subagents/send-elsewhere.ts): the same message `contacts send` queues,
// through the same guardrail, said back as the tool answers.

/** Undefined where no contact this conversation may use goes by that name. */
export type ContactWords = (conversationId: string, to: string, message: string) => Promise<ChildActionResult | undefined>;

const said = (outcome: S2sMessageSendOutcome, name: string): ChildActionResult => {
    switch (outcome.state) {
        case "refused":
            return { ok: false, message: `Not sent to "${name}": ${outcome.reason}` };
        case "asked":
            return { ok: true, note: `Held for a person: ${outcome.reason} (card ${outcome.needId}). It goes to "${name}" once they allow it: do not send it again.` };
        case "queued": {
            const thread = `a reply comes back in thread ${outcome.thread} (\`messages show ${outcome.thread}\`)`;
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
        const contact = await contactToWrite(sends, conversationId, to);
        if (contact === undefined) {
            return undefined;
        }
        if ("refused" in contact) {
            return { ok: false, message: contact.refused };
        }
        const name = contact.name ?? contact.document.name;
        if (message.length > S2S_MESSAGE_TEXT_MAX) {
            return { ok: false, message: `Nothing was sent: a message to a contact is at most ${S2S_MESSAGE_TEXT_MAX} characters, and this is ${message.length}. \`contacts send\` carries a file.` };
        }
        try {
            const whole = services();
            const asker = await turnAskerOf(askerDepsOf(whole), conversationId);
            const deps = { guard: sendGuardOf(whole), taskOf: taskOfTurnIn(whole) };
            return said(await sendAs(whole.s2s, deps, asker, { to: contact.id, text: message, files: [] }), name);
        } catch (error) {
            // The route's own refusals, thrown for a client: said here as the answer.
            if (error instanceof ORPCError) {
                return { ok: false, message: `Not sent to "${name}": ${error.message}` };
            }
            throw error;
        }
    };
