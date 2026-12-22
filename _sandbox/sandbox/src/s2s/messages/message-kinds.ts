import { S2S_MESSAGE_BYTES_MAX } from "@intentic/sandbox-contract/schemas/s2s";
import type { ContactRow } from "../contacts/contacts-store.js";
import type { S2sHearing } from "../heard.js";
import type { S2sDeps } from "../s2s-service.js";
import type { S2sKindOutcome, S2sKinds, S2sReceived } from "./kinds.js";
import type { MessageWake } from "./message-wake.js";
import { attachmentsOf, type StoredFile, type ThreadsStore } from "./threads-store.js";
import { opt } from "../../opt.js";

// A MESSAGE AND ITS RECEIPT, received: a message is filed into the contact's
// thread its envelope names, its files beside it, unread, and then heard by automations; one naming a conversation of its
// person's (`wake`) is also said into it (message-wake.ts); a receipt marks a sent message as read over there.

export interface MessageKindDeps {
    readonly threads: ThreadsStore;
    readonly heard: S2sHearing;
    readonly roster: S2sDeps["roster"];
    // Absent (a suite with no conversations), a message asking it is refused.
    readonly wake?: MessageWake | undefined;
}

type Decoded = { readonly ok: true; readonly files: readonly StoredFile[] } | { readonly ok: false; readonly error: string };

// A message's files decoded, within the drops' limits, each name once.
const decoded = (attachments: S2sReceived<"message">["payload"]["attachments"]): Decoded => {
    const files = attachments.map((file) => ({ name: file.name, bytes: Buffer.from(file.data, "base64") }));
    if (new Set(files.map((file) => file.name)).size !== files.length) {
        return { ok: false, error: "two files share a name" };
    }
    const total = files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
    return total > S2S_MESSAGE_BYTES_MAX ? { ok: false, error: `a message carries at most ${S2S_MESSAGE_BYTES_MAX / 1024 / 1024} MB of files` } : { ok: true, files };
};

// Why a message may not be said into the conversation it names; undefined when it may, or names none.
const wakeRefusal = async (deps: MessageKindDeps, row: ContactRow, conversationId: string | undefined): Promise<string | undefined> => {
    if (conversationId === undefined) {
        return undefined;
    }
    const person = row.scope.kind === "person" ? (await deps.roster()).callerOf(row.scope.person) : undefined;
    return person === undefined || deps.wake === undefined
        ? "only a person's contact queues a message into a conversation here, and only into one of their own"
        : deps.wake.refusal(person, conversationId);
};

const message = async (deps: MessageKindDeps, row: ContactRow, received: S2sReceived<"message">): Promise<S2sKindOutcome> => {
    const { threads, heard } = deps;
    const { header, payload, receivedAt } = received;
    const unwakeable = await wakeRefusal(deps, row, payload.wake);
    if (unwakeable !== undefined) {
        return { refused: "floor", error: unwakeable };
    }
    const files = decoded(payload.attachments);
    if (!files.ok) {
        return { refused: "malformed", error: files.error };
    }
    const filed = await threads.file(
        { contact: row.id, wire: header.thread ?? header.id },
        {
            id: header.id,
            direction: "in",
            kind: "message",
            ...opt("subject", payload.subject),
            text: payload.text,
            attachments: attachmentsOf(files.files),
            ...opt("as", header.as),
            ...opt("replyTo", header.replyTo),
            ...opt("task", payload.task),
            sentAt: header.sentAt,
            receivedAt,
            read: false,
        },
        files.files,
        { envelope: received.envelope, key: received.key },
    );
    if (filed.kind !== "filed") {
        return filed.kind === "full" ? { refused: "rate", error: filed.reason } : { refused: "malformed", error: filed.reason };
    }
    const event = {
        event: "message",
        contact: row,
        thread: filed.thread,
        envelope: header.id,
        subject: payload.subject,
        text: payload.text,
        attachments: files.files.map((file) => file.name),
        ...opt("task", payload.task),
        at: receivedAt,
    } as const;
    const { wake } = payload;
    const person = row.scope.kind === "person" ? row.scope.person : "";
    const words = { sandbox: row.name ?? row.document.name, person, text: payload.text, files: files.files.length, thread: filed.thread, message: header.id };
    return {
        stored: true,
        after: async () => {
            if (wake !== undefined) {
                await deps.wake?.say(wake, words);
            }
            await heard(event);
        },
    };
};

const receipt = async (threads: ThreadsStore, row: ContactRow, received: S2sReceived<"receipt">): Promise<S2sKindOutcome> => {
    const { payload } = received;
    const thread = await threads.ofMessage(payload.of);
    if (thread?.contact === row.id && payload.read) {
        await threads.changeMessage(thread.id, payload.of, (held) => (held.direction === "out" ? { ...held, theyReadAt: payload.at } : held));
    }
    return { stored: true };
};

/** Registers `message` and `receipt` with the inbox. */
export const registerMessageKinds = (deps: MessageKindDeps, kinds: Pick<S2sKinds, "register">): void => {
    kinds.register("message", async (received) =>
        received.contact === undefined ? { refused: "not_contact", error: "only a contact sends messages" } : message(deps, received.contact, received),
    );
    kinds.register("receipt", async (received) =>
        received.contact === undefined ? { refused: "not_contact", error: "only a contact sends receipts" } : receipt(deps.threads, received.contact, received),
    );
};
