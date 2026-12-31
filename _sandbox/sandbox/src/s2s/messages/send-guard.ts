import { createHash } from "node:crypto";
import { canonicalJson } from "@intentic/sandbox-contract/s2s";
import type { S2sMessageSend } from "@intentic/sandbox-contract/schemas/s2s";
import type { Services } from "../../composition.js";
import type { OutwardAsk } from "../../guard/outbound-guard.js";
import { opt } from "../../opt.js";
import type { S2sAsker } from "../askers.js";
import type { ContactRow } from "../contacts/contacts-store.js";

// AN AGENT'S SEND IS AN OUTWARD ACTION: the outward gate decides it as it
// decides a channel message, under the owner's guardrail for `outward.actions` (item `messages.message.send`, or
// `messages.*`; guard/outbound-guard.ts), and it leaves the same Activity row a channel message does. A person's own send
// from the editor is theirs, and is neither gated nor recorded.
//
// (2026-12-21) A send back to the contact whose task the turn works on (messages.routes.ts boundTask) is not raised for the
// outside content that task brought in: the task's closing report goes to that contact with no gate at all, and the task's
// own opening words tell it to send files back this way, so under Comfort every such reply queued for the owner while
// guarding nothing. The owner's guardrail for messages still answers it (Secure, or a rule of theirs, still queues).

// The action's key in the owner's rules: `<provider>.<type>`.
const S2S_SEND_ACTION = { provider: "messages", type: "message.send" } as const;

// What of a send the guard weighs: everything that leaves, not only its words.
export type GuardedSend = Pick<S2sMessageSend, "text" | "subject" | "thread" | "replyTo" | "files" | "chat" | "wake">;

export interface SendGuard {
    // The owner's guardrail on an agent's send from one conversation to one contact: the refusal (never, queued, a
    // declined card, the approvals queue where no card can go up), else undefined. `toOrigin`: the contact handed this
    // conversation the task it works on, or its own message is what the turn answers (chats/chat-doors.ts answersItsContact).
    readonly refusal: (conversationId: string, contact: string, message: GuardedSend, toOrigin?: boolean) => Promise<string | undefined>;
    // The Activity row for an agent's send, refused or queued.
    readonly record: (asker: Extract<S2sAsker, { kind: "turn" }>, row: ContactRow, text: string, refused: string | undefined) => void;
}

/**
 * A send as the outward gate holds it: the question names the contact; the key the owner's yes is kept under is the whole
 * send (its words, subject, thread, the chat it is for and every file by its name and a digest of its bytes),
 * so a yes for a message is never spent on the same words with a file added; and a queued need shows all of it but the files' bytes. Pure.
 */
export const sendAsk = (conversationId: string, contact: string, message: GuardedSend, toOrigin = false): OutwardAsk => {
    const files = message.files.map((file) => ({ name: file.name, bytes: Buffer.byteLength(file.data, "base64"), sha256: createHash("sha256").update(file.data).digest("hex") }));
    const chat = message.chat ?? message.wake;
    const key = canonicalJson({ contact, text: message.text, subject: message.subject ?? null, thread: message.thread ?? null, replyTo: message.replyTo ?? null, files, ...opt("chat", chat) });
    const shown = [
        `To ${contact}`,
        ...(message.subject === undefined ? [] : [`Subject: ${message.subject}`]),
        ...(chat === undefined ? [] : [`For the chat ${chat} there`]),
        "",
        message.text,
        ...(files.length === 0 ? [] : ["", `Files: ${files.map((file) => `${file.name} (${String(file.bytes)} bytes)`).join(", ")}`]),
    ].join("\n");
    return {
        ...S2S_SEND_ACTION,
        conversationId,
        call: `${contact}\u0000${message.text}`,
        whole: async () => ({ key, shown }),
        title: `Let the agent send a message to ${contact}?`,
        ...(toOrigin ? { returnsToOrigin: true } : {}),
    };
};

export const sendGuardOf = (services: Pick<Services, "outwardGate" | "activity" | "logger">): SendGuard => ({
    refusal: async (conversationId, contact, message, toOrigin) => {
        const answer = await services.outwardGate.check(sendAsk(conversationId, contact, message, toOrigin));
        return answer.allow ? undefined : answer.reason;
    },
    record: (asker, row, text, refused) => {
        void services.activity
            .append({
                provider: S2S_SEND_ACTION.provider,
                direction: "out",
                type: S2S_SEND_ACTION.type,
                channelId: row.address,
                content: text,
                conversationId: asker.conversationId,
                ...opt("outcome", refused === undefined ? undefined : ("error" as const)),
                ...opt("error", refused),
            })
            .catch((error: Error) => services.logger.warn({ err: error }, "activity append failed"));
    },
});
