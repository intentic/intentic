import { DropWakeSchema } from "@intentic/sandbox-contract/schemas/account-routes";
import { type RandomBytes, uuidv7 } from "@intentic/sandbox-contract/s2s";
import { S2S_MESSAGE_BYTES_MAX, type S2sMessageSend, type S2sMessageSendOutcome, type S2sPayload, type S2sSentBy } from "@intentic/sandbox-contract/schemas/s2s";
import { opt } from "../../opt.js";
import { mayUse, type S2sAsker } from "../askers.js";
import type { ContactRow, ContactsStore } from "../contacts/contacts-store.js";
import { personOf, type S2sOutbox, type Settled } from "./outbox.js";
import { attachmentsOf, type NewMessage, type StoredFile, type StoredLarge, type StoredOne, type ThreadsStore } from "./threads-store.js";

// SENDING A MESSAGE: a person in the editor, or an agent through `contacts send`
// with its turn proof, over a contact they may use. The message is filed in its thread at once, `queued`, its files
// staged with the outbox entry, and the answer goes back before any attempt; the outbox's attempts move its delivery to
// `sent` or `undelivered` (deliveryOf, below). A turn's send has already passed the owner's action rules at the route.

export interface SendDeps {
    readonly contacts: Pick<ContactsStore, "get">;
    readonly threads: ThreadsStore;
    readonly outbox: Pick<S2sOutbox, "enqueue">;
    readonly now: () => number;
    readonly random?: RandomBytes;
}

export interface SendRefusal {
    readonly error: string;
    readonly status: 400 | 404;
}

const TOO_MUCH = `a message carries at most ${S2S_MESSAGE_BYTES_MAX / 1024 / 1024} MB of files`;

/** A message's files decoded, sent or received: each name once, within the limit, or why not. */
export const filesOf = (sent: S2sMessageSend["files"]): readonly StoredFile[] | SendRefusal => {
    const files = sent.map((file) => ({ name: file.name, bytes: Buffer.from(file.data, "base64") }));
    if (new Set(files.map((file) => file.name)).size !== files.length) {
        return { error: "two files share a name", status: 400 };
    }
    return files.reduce((sum, file) => sum + file.bytes.byteLength, 0) > S2S_MESSAGE_BYTES_MAX ? { error: TOO_MUCH, status: 400 } : files;
};

// Who here sent it, kept on the message so its thread can say so: the conversation whose turn sent it, or the person.
const sentBy = (asker: S2sAsker): S2sSentBy | undefined => {
    if (asker.kind === "person") {
        return { kind: "person", email: asker.email };
    }
    // A drop queued before 2026-12-21 may name no conversation (account-routing/messages/drop-as-message.ts).
    return asker.kind === "turn" && asker.conversationId !== "" ? { kind: "conversation", id: asker.conversationId } : undefined;
};

const isLarge = (file: StoredOne): file is StoredLarge => "large" in file;
const rides = (file: StoredOne): file is StoredFile => !isLarge(file);

/** What a send brings that its request did not: the id it was given before it was filed, and its files, the large ones beside the store already (large-files.ts). */
export interface Carried {
    readonly id: string;
    readonly files: readonly StoredOne[];
}

export interface SendOptions {
    // The task the contact handed this sandbox (its request id there) that this goes under: a task's own conversation sending
    // its files back (asker-send.ts boundTask).
    readonly task?: string | undefined;
    readonly carried?: Carried | undefined;
}

/** Files one send in its contact's thread, `queued`, and hands it to the outbox; one the outbox refuses stays there undelivered. */
export const fileAndQueue = async (
    deps: Pick<SendDeps, "threads" | "outbox">,
    contact: ContactRow,
    thread: string | undefined,
    message: Omit<NewMessage, "direction" | "read" | "delivery">,
    payload: S2sPayload,
    files: readonly StoredOne[] = [],
): Promise<S2sMessageSendOutcome> => {
    const { id, replyTo } = message;
    const filed = await deps.threads.file({ contact: contact.id, thread }, { ...message, direction: "out", read: true, delivery: { state: "queued", attempts: 0 } }, files);
    if (filed.kind !== "filed") {
        return { state: "refused", reason: filed.reason };
    }
    const queued = await deps.outbox.enqueue({ id, contact, payload, thread: filed.wire, replyTo, files: files.filter(rides) });
    if ("refused" in queued) {
        await deps.threads.changeMessage(filed.thread, id, (held) => ({ ...held, delivery: { state: "undelivered", attempts: 0, reason: queued.refused } }));
        return { state: "refused", reason: queued.refused };
    }
    return { state: "queued", id, thread: filed.thread };
};

/** Files one message in its thread and the outbox, or answers why not. */
export const sendMessage = async (deps: SendDeps, asker: S2sAsker, input: S2sMessageSend, { task, carried }: SendOptions = {}): Promise<S2sMessageSendOutcome | SendRefusal> => {
    const row = await deps.contacts.get(input.to);
    if (row === undefined || !mayUse(asker, row.scope)) {
        return { error: `no contact ${input.to} you may send to here: \`contacts\` lists them`, status: 404 };
    }
    if (row.state === "blocked" || row.state === "pending-in") {
        return { state: "refused", reason: row.state === "blocked" ? `${row.address} is blocked here` : `${row.address} asked to be a contact: accept it first` };
    }
    const files = carried?.files ?? filesOf(input.files);
    if ("error" in files) {
        return files;
    }
    const thread = input.thread === undefined ? undefined : await deps.threads.get(input.thread);
    if (input.thread !== undefined && thread?.contact !== row.id) {
        return { error: `no thread ${input.thread} with ${row.address} here`, status: 404 };
    }
    const sentAt = deps.now();
    const by = sentBy(asker);
    const chat = input.chat ?? input.wake;
    const words = { ...opt("subject", input.subject), text: input.text, ...opt("task", task), ...opt("toChat", chat) };
    const message = {
        ...words,
        id: carried?.id ?? uuidv7(sentAt, deps.random),
        kind: "message" as const,
        attachments: attachmentsOf(files),
        ...opt("as", personOf(row)),
        ...opt("replyTo", input.replyTo),
        sentAt,
        ...opt("by", by),
    };
    const large = files.filter(isLarge).toSorted((a, b) => a.large - b.large).map(({ name, size }) => ({ name, size }));
    const payload = {
        kind: "message" as const,
        ...words,
        attachments: [],
        ...opt("large", large.length === 0 ? undefined : large),
        ...opt("fromChat", by?.kind === "conversation" ? by.id : undefined),
        // A build from before `toChat` reads this, over a person's contact alone; it refuses the whole message on any other.
        ...opt("wake", row.scope.kind === "person" && DropWakeSchema.safeParse(chat).success ? chat : undefined),
    };
    return fileAndQueue(deps, row, thread?.id, message, payload, files);
};

/** A sent message's delivery as its thread shows it, from what the outbox's attempt came to. */
export const deliveryOf = (settled: Settled): { readonly state: "queued" | "sent" | "undelivered"; readonly attempts: number; readonly reason?: string } =>
    settled.state === "sent" ? { state: "sent", attempts: settled.attempts } : { state: settled.state, attempts: settled.attempts, reason: settled.reason.slice(0, 500) };
