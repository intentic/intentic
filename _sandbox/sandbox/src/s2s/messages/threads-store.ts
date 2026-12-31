import { randomUUID } from "node:crypto";
import { keyedLock } from "@intentic/base/async";
import { parseJsonOr } from "@intentic/base/json";
import { immediateTransaction } from "@intentic/base/sqlite";
import { fromBase64Url, openSealedBody, toBase64Url } from "@intentic/sandbox-contract/s2s";
import {
    S2S_SUBJECT_MAX,
    type S2sAttachmentMeta,
    type S2sEnvelope,
    S2sEnvelopeSchema,
    S2sPersonSchema,
    S2sRefSchema,
    S2sThreadMessageSchema,
} from "@intentic/sandbox-contract/schemas/s2s";
import { z } from "zod";
import { opt } from "../../opt.js";
import { nativeAead } from "../native-cipher.js";
import { largeBytes, type LargeFiles } from "./large-files.js";
import type { AtRestSealer } from "../../store/encryption/at-rest.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { type S2sDb, sealedFor } from "../store/s2s-db.js";

// THE INBOX'S THREADS: received and sent messages side by side in s2s.db
// (store/s2s-db.ts), each received one read or unread and each sent one with its delivery. What a message says is sealed
// under the at-rest key and opened when a thread is read; a received message's envelope is kept whole and sealed beside
// it; every message's files are kept sealed beside it, one row each, so one of them is read without the others. A thread's id
// here is this sandbox's own; `wire` is the id both sides name it by on the envelope, filed per contact, so no contact
// can write into another's thread by naming its id. Bounded like the drops' inbox: a contact looping on messages fills
// its thread, never the disk. A message's id is the envelope's, chosen by its sender, so one already filed in another
// thread or the other way (a contact sending back the id of a message this sandbox sent it) is refused, never written
// over that message or its files. A file too large for its message is no row's: the row says where it is (large-files.ts).

// How many threads, and how many messages in one, before the next is refused (429, which the sender retries).
const S2S_THREADS_MAX = 500;
const S2S_THREAD_MESSAGES_MAX = 1000;

const StoredMessageSchema = S2sThreadMessageSchema.omit({ thread: true, contact: true, readAt: true }).extend({
    // When the contact said it read it (a `receipt`), for a sent one.
    theyReadAt: z.number().int().optional(),
});
export type StoredMessage = z.infer<typeof StoredMessageSchema>;

// A sender from before contacts: a sandbox whose build dropped through the account door (account-routing/messages/drop-threads.ts),
// with no key, so its thread's contact is no contact row and nothing is sent back over it. Its person is whom the
// thread is shown to, as a person-scoped contact's thread is. No thread gains one any more; the ones it left are kept.
const LegacySenderSchema = z.object({
    sandboxId: z.string().min(1).max(100),
    sandboxName: z.string().max(120),
    person: S2sPersonSchema,
});
export type LegacySender = z.infer<typeof LegacySenderSchema>;

const ThreadRecordSchema = z.object({
    contact: S2sRefSchema,
    wire: S2sRefSchema.describe("The id both sides name the thread by on the envelope."),
    subject: z.string().max(S2S_SUBJECT_MAX).optional(),
    messages: z.array(StoredMessageSchema),
    createdAt: z.number().int(),
    legacy: LegacySenderSchema.optional().describe("Who dropped into it through the account door, for a thread whose contact is a sender from before contacts."),
});
export type ThreadRecord = z.infer<typeof ThreadRecordSchema> & { readonly id: string };

// The threads as files, one per thread, as builds before s2s.db kept them: read only by the steps that move them into it
// (store/s2s-import.ts) and that file old drops into them (account-routing/messages/drop-threads.ts).
export const s2sThreadsDocument = defineDocument({
    root: "history",
    path: "s2s-threads/",
    // Left out of a bundle: s2s.db's snapshot carries the conversations, and these files are plain.
    portability: "derived",
    directory: true,
    schema: ThreadRecordSchema,
});

// A message and the thread it is in, that thread's other messages left unopened.
export interface Placed {
    readonly thread: Omit<ThreadRecord, "messages">;
    readonly message: StoredMessage;
}

// What a picture is encoded as for a conversation to draw.
export type PictureType = "image/avif" | "image/webp";
// A kept picture: its bytes, or word that the file has nothing smaller to draw (message-looks.ts).
export type KeptPicture = { readonly kind: "made"; readonly bytes: Buffer } | { readonly kind: "none" };

export interface StoredFile {
    readonly name: string;
    readonly bytes: Buffer;
}
// One that went ahead of its message, already beside the store: which of the message's large files it is.
export interface StoredLarge {
    readonly name: string;
    readonly size: number;
    readonly large: number;
}
export type StoredOne = StoredFile | StoredLarge;

// A message's file as it is read: whole, or from one byte to another.
export interface OpenedFile {
    readonly size: number;
    readonly bytes: (start?: number, end?: number) => AsyncIterable<Uint8Array>;
}

// A message as it is filed: everything but where it belongs, which the filing names.
export type NewMessage = Omit<StoredMessage, "theyReadAt">;

// Where a message is filed: the contact's thread named, or the one `wire` names.
export interface Where {
    readonly contact: string;
    readonly thread?: string | undefined;
    readonly wire?: string | undefined;
    readonly legacy?: LegacySender | undefined;
}

// The envelope a received message came in and the body key it opened under: kept so it can be opened again as it arrived.
export interface Arrived {
    readonly envelope: S2sEnvelope;
    readonly key: Uint8Array;
}

export type Filed = { readonly kind: "filed"; readonly thread: string; readonly wire: string } | { readonly kind: "full" | "taken"; readonly reason: string };

export interface ThreadsStore {
    readonly list: () => Promise<readonly ThreadRecord[]>;
    readonly get: (id: string) => Promise<ThreadRecord | undefined>;
    // Files a message into the contact's thread `wire` names (a new one when it names none, or one not seen yet), its
    // files beside it, or for a received one (`arrived`) its envelope; refused when the inbox or the thread is full.
    // `legacy` names a sender from before contacts.
    readonly file: (where: Where, message: NewMessage, files: readonly StoredOne[], arrived?: Arrived) => Promise<Filed>;
    // Changes one message of a thread; false when either is gone.
    readonly changeMessage: (thread: string, message: string, change: (held: StoredMessage) => StoredMessage) => Promise<boolean>;
    // Marks every received message read, answering the newest that was not. Never a call's line, which each side files for
    // itself: a receipt naming one would name nothing over there.
    readonly markRead: (thread: string) => Promise<StoredMessage | undefined>;
    // The contact's thread `wire` names, when there is one.
    readonly byWire: (contact: string, wire: string) => Promise<ThreadRecord | undefined>;
    // Whether a chat here ever sent this contact a message.
    readonly wrote: (contact: string, chat: string) => Promise<boolean>;
    // The thread a message is in, by the message's id.
    readonly ofMessage: (message: string) => Promise<ThreadRecord | undefined>;
    // The same for a reader of that message alone: its thread may hold a thousand others, none of which is opened.
    readonly placed: (message: string) => Promise<Placed | undefined>;
    // A message's file whole, by name; a large one only while it is small enough to hold (WHOLE_BYTES_MAX).
    readonly fileOf: (message: string, name: string) => Promise<Buffer | undefined>;
    // The same to be read as it is asked for, however large.
    readonly openFile: (message: string, name: string) => Promise<OpenedFile | undefined>;
    // A file's kept picture encoded as `type`, by the file's name; undefined until one was made or found not worth making.
    readonly pictureOf: (message: string, name: string, type: PictureType) => Promise<KeptPicture | undefined>;
    // Keeps a file's picture beside it; none (undefined) for a file there is nothing smaller to draw of.
    readonly keepPicture: (message: string, name: string, type: PictureType, bytes: Buffer | undefined) => Promise<void>;
    readonly remove: (thread: string) => Promise<boolean>;
}

// A thread id this side mints.
const mintThreadId = (): string => `t-${randomUUID().replaceAll("-", "")}`;
const ENTRY_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,59}$/u;

// A file's own name, never a path.
const ownName = (name: string): boolean => !/[/\\\0]/u.test(name) && name !== "." && name !== "..";

const SealedTextSchema = z.object({ sealed: z.string() });

// What a thread keeps sealed, and what a message does: everything but its clear columns.
const ThreadSealedSchema = z.object({ subject: z.string().max(S2S_SUBJECT_MAX).optional(), legacy: LegacySenderSchema.optional() });
type ThreadSealed = z.infer<typeof ThreadSealedSchema>;
const SaidSchema = z.record(z.string(), z.unknown()).catch({});
const DeliveryOnlySchema = StoredMessageSchema.pick({ delivery: true });

// The rows as SQLite answers them, read at the boundary.
const ThreadRowSchema = z.object({ id: z.string(), contact: z.string(), wire: z.string(), created_at: z.number(), sealed: z.string() });
type ThreadRow = z.infer<typeof ThreadRowSchema>;
const MessageRowSchema = z.object({
    id: z.string(),
    thread: z.string(),
    direction: z.string(),
    kind: z.string(),
    reply_to: z.string().nullable(),
    sent_at: z.number(),
    received_at: z.number().nullable(),
    read: z.number(),
    delivery: z.string().nullable(),
    their_read_at: z.number().nullable(),
    envelope_key: z.string().nullable(),
    sealed: z.string(),
});
type MessageRow = z.infer<typeof MessageRowSchema>;

// A message from its row: the clear columns over the sealed rest, read as the schema says; undefined when it does not.
const messageOf = (row: MessageRow, sealer: AtRestSealer): StoredMessage | undefined => {
    const said = SaidSchema.parse(parseJsonOr(sealer.openText(row.sealed, sealedFor.message(row.id)), undefined));
    const delivery = row.delivery === null ? undefined : DeliveryOnlySchema.safeParse({ delivery: parseJsonOr(row.delivery, undefined) }).data?.delivery;
    const parsed = StoredMessageSchema.safeParse({
        ...said,
        id: row.id,
        direction: row.direction,
        kind: row.kind,
        ...opt("replyTo", row.reply_to ?? undefined),
        sentAt: row.sent_at,
        ...opt("receivedAt", row.received_at ?? undefined),
        read: row.read === 1,
        ...opt("delivery", delivery),
        ...opt("theyReadAt", row.their_read_at ?? undefined),
    });
    return parsed.success ? parsed.data : undefined;
};

// A message's clear columns, and the rest of it sealed.
const columnsOf = (message: StoredMessage, sealer: AtRestSealer) => {
    const { id, direction, kind, replyTo, sentAt, receivedAt, read, delivery, theyReadAt, ...said } = message;
    return {
        id,
        direction,
        kind,
        reply_to: replyTo ?? null,
        sent_at: sentAt,
        received_at: receivedAt ?? null,
        read: read ? 1 : 0,
        delivery: delivery === undefined ? null : JSON.stringify(delivery),
        their_read_at: theyReadAt ?? null,
        sealed: sealer.sealText(JSON.stringify(said), sealedFor.message(id)),
    };
};

const threadSealedOf = (row: ThreadRow, sealer: AtRestSealer): ThreadSealed =>
    ThreadSealedSchema.safeParse(parseJsonOr(sealer.openText(row.sealed, sealedFor.thread(row.id)), undefined)).data ?? {};

const recordOf = (row: ThreadRow, messages: readonly MessageRow[], sealer: AtRestSealer): ThreadRecord => {
    const { subject, legacy } = threadSealedOf(row, sealer);
    return {
        id: row.id,
        contact: row.contact,
        wire: row.wire,
        ...opt("subject", subject),
        messages: messages.flatMap((message) => messageOf(message, sealer) ?? []),
        createdAt: row.created_at,
        ...opt("legacy", legacy),
    };
};

// A received message's files, read from its envelope: the envelope opened from its sealed row, then its body with the key
// kept beside the message. All of them, since opening it for one has every other in hand.
const filesInEnvelope = (store: S2sDb, sealer: AtRestSealer, row: MessageRow): StoredFile[] => {
    const sealed = SealedTextSchema.safeParse(store.db.prepare("SELECT sealed FROM envelope WHERE message = ?").get(row.id)).data?.sealed;
    if (sealed === undefined || row.envelope_key === null) {
        return [];
    }
    const envelope = S2sEnvelopeSchema.safeParse(parseJsonOr(sealer.openText(sealed, sealedFor.envelope(row.id)), undefined)).data;
    const key = fromBase64Url(sealer.openText(row.envelope_key, sealedFor.envelopeKey(row.id)));
    const payload = envelope !== undefined && key !== undefined ? openSealedBody(envelope, key, nativeAead) : undefined;
    return payload?.kind === "message" ? payload.attachments.map((file) => ({ name: file.name, bytes: Buffer.from(file.data, "base64") })) : [];
};

// Which of a message's kept files has a name: each of its few files' sealed name opened until one matches, and no file's
// bytes read for it.
const SlotRowSchema = z.object({ slot: z.number(), meta: z.string() });
const FileMetaSchema = z.object({ name: z.string(), size: z.number().optional(), large: z.number().int().optional() });
type FileMeta = z.infer<typeof FileMetaSchema>;
const metaAt = (store: S2sDb, sealer: AtRestSealer, message: string, slot: number): FileMeta | undefined => {
    const row = SlotRowSchema.safeParse(store.db.prepare("SELECT slot, meta FROM file WHERE message = ? AND slot = ?").get(message, slot)).data;
    return row === undefined ? undefined : FileMetaSchema.safeParse(parseJsonOr(sealer.openText(row.meta, sealedFor.fileMeta(message, slot)), undefined)).data;
};
const slotOf = (store: S2sDb, sealer: AtRestSealer, message: string, name: string): number | undefined => {
    const rows = store.db.prepare("SELECT slot, meta FROM file WHERE message = ? ORDER BY slot").all(message);
    const named = rows.find((row) => {
        const file = SlotRowSchema.safeParse(row).data;
        return file !== undefined && FileMetaSchema.safeParse(parseJsonOr(sealer.openText(file.meta, sealedFor.fileMeta(message, file.slot)), undefined)).data?.name === name;
    });
    return SlotRowSchema.safeParse(named).data?.slot;
};

const DataRowSchema = z.object({ data: z.instanceof(Uint8Array) });
const keptFile = (store: S2sDb, sealer: AtRestSealer, message: string, slot: number): Buffer | undefined => {
    const row = DataRowSchema.safeParse(store.db.prepare("SELECT data FROM file WHERE message = ? AND slot = ?").get(message, slot)).data;
    return row === undefined ? undefined : sealer.openBytes(row.data, sealedFor.file(message, slot));
};

// The mark, in place of a type, of a file there is nothing smaller to draw of.
const NO_PICTURE = "none";
const PictureRowSchema = z.object({ type: z.string(), data: z.instanceof(Uint8Array) });
const keptPicture = (store: S2sDb, sealer: AtRestSealer, message: string, slot: number, type: PictureType): KeptPicture | undefined => {
    const row = PictureRowSchema.safeParse(
        store.db.prepare("SELECT type, data FROM picture WHERE message = ? AND slot = ? AND type IN (?, ?)").get(message, slot, type, NO_PICTURE),
    ).data;
    if (row === undefined) {
        return undefined;
    }
    return row.type === NO_PICTURE ? { kind: "none" } : { kind: "made", bytes: sealer.openBytes(row.data, sealedFor.picture(message, slot, row.type)) };
};

type Place = { readonly id: string; readonly held?: ThreadRow } | { readonly full: string };

// What the threads read straight off their tables: no opening, so a check costs a query.
const threadReads = (db: S2sDb["db"]) => {
    const threadRow = (id: string): ThreadRow | undefined => ThreadRowSchema.safeParse(db.prepare("SELECT * FROM thread WHERE id = ?").get(id)).data;
    const messageRow = (id: string): MessageRow | undefined => MessageRowSchema.safeParse(db.prepare("SELECT * FROM message WHERE id = ?").get(id)).data;
    const messageRows = (sql: string, ...values: string[]): MessageRow[] => db.prepare(sql).all(...values).flatMap((row) => MessageRowSchema.safeParse(row).data ?? []);
    const byWireRow = (contact: string, wire: string): ThreadRow | undefined =>
        ThreadRowSchema.safeParse(db.prepare("SELECT * FROM thread WHERE contact = ? AND wire = ?").get(contact, wire)).data;
    const count = (sql: string, ...values: string[]): number => Number(db.prepare(sql).get(...values)?.["n"] ?? 0);

    // Why a message's id cannot be filed where asked: another contact's thread, or a message the other way, holds it.
    const takenIn = (where: Where, message: NewMessage): string | undefined => {
        const held = messageRow(message.id);
        const holder = held === undefined ? undefined : threadRow(held.thread);
        return held === undefined || (holder?.contact === where.contact && held.direction === message.direction)
            ? undefined
            : `a message ${message.id} is already filed here: an envelope's id is never reused`;
    };

    // The thread a filing lands in: the one named, the contact's thread for `wire`, or a new one.
    const placeOf = (where: Where): Place => {
        const named = where.thread === undefined || !ENTRY_ID.test(where.thread) ? undefined : threadRow(where.thread);
        const held = named?.contact === where.contact ? named : where.wire === undefined ? undefined : byWireRow(where.contact, where.wire);
        if (held !== undefined) {
            return count("SELECT count(*) AS n FROM message WHERE thread = ?", held.id) >= S2S_THREAD_MESSAGES_MAX
                ? { full: `this thread already holds ${S2S_THREAD_MESSAGES_MAX} messages: start another` }
                : { id: held.id, held };
        }
        if (count("SELECT count(*) AS n FROM thread") >= S2S_THREADS_MAX) {
            return { full: `this sandbox's inbox already holds ${S2S_THREADS_MAX} threads: its people delete what is dealt with first` };
        }
        return { id: mintThreadId() };
    };

    const allThreads = (): ThreadRow[] => db.prepare("SELECT * FROM thread ORDER BY created_at, id").all().flatMap((row) => ThreadRowSchema.safeParse(row).data ?? []);
    return { threadRow, messageRow, messageRows, byWireRow, takenIn, placeOf, allThreads };
};

// What filing writes, inside the one transaction that files a message.
const threadWrites = (db: S2sDb["db"]) => {
    // The thread row as the filing leaves it: made, or its subject and legacy sender kept up to date. Answers its wire id.
    const placeThread = (sealer: AtRestSealer, where: Where, place: { readonly id: string; readonly held?: ThreadRow }, message: NewMessage): string => {
        const held = place.held === undefined ? undefined : threadSealedOf(place.held, sealer);
        const next: ThreadSealed = { ...opt("subject", held?.subject ?? message.subject), ...opt("legacy", where.legacy ?? held?.legacy) };
        const sealed = sealer.sealText(JSON.stringify(next), sealedFor.thread(place.id));
        if (place.held === undefined) {
            const wire = where.wire ?? place.id;
            db.prepare("INSERT INTO thread (id, contact, wire, created_at, sealed) VALUES (?, ?, ?, ?, ?)").run(place.id, where.contact, wire, message.sentAt, sealed);
            return wire;
        }
        if (JSON.stringify(next) !== JSON.stringify(held)) {
            db.prepare("UPDATE thread SET sealed = ? WHERE id = ?").run(sealed, place.id);
        }
        return place.held.wire;
    };

    // The message in its thread, in place of any earlier filing of the same id, with its files.
    const putMessage = (sealer: AtRestSealer, thread: string, message: StoredMessage, files: readonly StoredOne[], arrived: Arrived | undefined): void => {
        const envelopeKey = arrived === undefined ? undefined : sealer.sealText(toBase64Url(arrived.key), sealedFor.envelopeKey(message.id));
        const columns = columnsOf(message, sealer);
        db.prepare("DELETE FROM message WHERE id = ?").run(message.id);
        db.prepare(
            `INSERT INTO message (id, thread, direction, kind, reply_to, sent_at, received_at, read, delivery, their_read_at, envelope_key, sealed)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(columns.id, thread, columns.direction, columns.kind, columns.reply_to, columns.sent_at, columns.received_at, columns.read, columns.delivery, columns.their_read_at, envelopeKey ?? null, columns.sealed);
        if (arrived !== undefined) {
            db.prepare("INSERT INTO envelope (message, sealed) VALUES (?, ?)").run(message.id, sealer.sealText(JSON.stringify(arrived.envelope), sealedFor.envelope(message.id)));
        }
        putFiles(sealer, message.id, files);
    };

    const putFiles = (sealer: AtRestSealer, message: string, files: readonly StoredOne[]): void => {
        const insert = db.prepare("INSERT INTO file (message, slot, meta, data) VALUES (?, ?, ?, ?)");
        files
            .filter((each) => ownName(each.name))
            .forEach((file, slot) => {
                const meta = "bytes" in file ? { name: file.name, size: file.bytes.byteLength } : { name: file.name, size: file.size, large: file.large };
                const bytes = "bytes" in file ? file.bytes : new Uint8Array();
                insert.run(message, slot, sealer.sealText(JSON.stringify(meta), sealedFor.fileMeta(message, slot)), sealer.sealBytes(bytes, sealedFor.file(message, slot)));
            });
    };

    // A message as `change` leaves it: its clear columns and its sealed rest.
    const rewrite = (sealer: AtRestSealer, message: StoredMessage): void => {
        const columns = columnsOf(message, sealer);
        db.prepare("UPDATE message SET read = ?, delivery = ?, their_read_at = ?, received_at = ?, sealed = ? WHERE id = ?").run(
            columns.read,
            columns.delivery,
            columns.their_read_at,
            columns.received_at,
            columns.sealed,
            message.id,
        );
    };
    return { placeThread, putMessage, putFiles, rewrite };
};

// Filing, changing and reading-all: every change goes one at a time, since an id is checked across every thread.
const threadChanges = (store: S2sDb, reads: ReturnType<typeof threadReads>, large: LargeFiles | undefined) => {
    const { db } = store;
    const writes = threadWrites(db);
    const serialize = keyedLock<string>();
    const one = async <T>(work: () => Promise<T>): Promise<T> => serialize("threads", work);

    const file: ThreadsStore["file"] = async (where, message, files, arrived) =>
        one(async () => {
            const sealer = await store.sealer();
            const taken = reads.takenIn(where, message);
            if (taken !== undefined) {
                return { kind: "taken", reason: taken };
            }
            const place = reads.placeOf(where);
            if ("full" in place) {
                return { kind: "full", reason: place.full };
            }
            return immediateTransaction(db, () => {
                const wire = writes.placeThread(sealer, where, place, message);
                writes.putMessage(sealer, place.id, message, files, arrived);
                return { kind: "filed", thread: place.id, wire } as const;
            });
        });

    const changeMessage: ThreadsStore["changeMessage"] = async (thread, message, change) =>
        one(async () => {
            const row = reads.messageRow(message);
            const sealer = await store.sealer();
            const held = row?.thread === thread ? messageOf(row, sealer) : undefined;
            if (held === undefined) {
                return false;
            }
            writes.rewrite(sealer, { ...change(held), id: message });
            return true;
        });

    const markRead: ThreadsStore["markRead"] = async (thread) =>
        one(async () => {
            const newest = reads.messageRows("SELECT * FROM message WHERE thread = ? AND direction = 'in' AND read = 0 AND kind != 'call' ORDER BY sent_at, rowid", thread).at(-1);
            db.prepare("UPDATE message SET read = 1 WHERE thread = ? AND direction = 'in' AND read = 0").run(thread);
            return newest === undefined ? undefined : messageOf(newest, await store.sealer());
        });

    const remove: ThreadsStore["remove"] = async (thread) =>
        one(async () => {
            const contact = reads.threadRow(thread)?.contact;
            const messages = db.prepare("SELECT id FROM message WHERE thread = ?").all(thread).map((row) => String(row["id"]));
            // Its messages, their envelopes and files go with it (ON DELETE CASCADE), and secure_delete zeroes what they held.
            const removed = Number(db.prepare("DELETE FROM thread WHERE id = ?").run(thread).changes) > 0;
            if (removed && large !== undefined && contact !== undefined) {
                for (const message of messages) {
                    await large.remove(contact, message);
                }
            }
            return removed;
        });
    return { file, changeMessage, markRead, remove };
};

// The largest file handed out whole: what decoding a picture or a film's first frame may hold in memory.
const WHOLE_BYTES_MAX = 64 * 1024 * 1024;
const openedWhole = (bytes: Buffer): OpenedFile => ({
    size: bytes.byteLength,
    async *bytes (start = 0, end = bytes.byteLength - 1) {
        yield bytes.subarray(start, end + 1);
    },
});
const collected = async (bytes: AsyncIterable<Uint8Array>): Promise<Buffer> => {
    const parts: Uint8Array[] = [];
    for await (const part of bytes) {
        parts.push(part);
    }
    return parts.length === 1 && parts[0] instanceof Buffer ? parts[0] : Buffer.concat(parts);
};

// A message's files and their pictures. A received message filed before its files had rows of their own gets them the first
// time one is asked for: its envelope opened once, every file in it kept.
const threadFiles = (store: S2sDb, reads: ReturnType<typeof threadReads>, large: LargeFiles | undefined) => {
    const { db } = store;
    const writes = threadWrites(db);
    const slotFor = (sealer: AtRestSealer, message: string, name: string): number | undefined => {
        const row = ownName(name) ? reads.messageRow(message) : undefined;
        if (row === undefined) {
            return undefined;
        }
        const listed = messageOf(row, sealer)?.attachments.some((file) => file.name === name) === true;
        if (listed && row.envelope_key !== null && db.prepare("SELECT 1 FROM file WHERE message = ? LIMIT 1").get(message) === undefined) {
            const files = filesInEnvelope(store, sealer, row);
            immediateTransaction(db, () => writes.putFiles(sealer, message, files));
        }
        return slotOf(store, sealer, message, name);
    };
    const openFile: ThreadsStore["openFile"] = async (message, name) => {
        const sealer = await store.sealer();
        const slot = slotFor(sealer, message, name);
        const meta = slot === undefined ? undefined : metaAt(store, sealer, message, slot);
        if (slot === undefined || meta === undefined) {
            return undefined;
        }
        if (meta.large === undefined) {
            const bytes = keptFile(store, sealer, message, slot);
            return bytes === undefined ? undefined : openedWhole(bytes);
        }
        const contact = reads.threadRow(reads.messageRow(message)?.thread ?? "")?.contact;
        const file = contact === undefined ? undefined : { contact, message, file: meta.large, size: meta.size ?? 0 };
        // One sent long ago, or left behind on another computer, is listed and no longer here.
        return file === undefined || large === undefined || !(await large.whole(file)) ? undefined : { size: file.size, bytes: (start, end) => largeBytes(large, file, start, end) };
    };
    const fileOf: ThreadsStore["fileOf"] = async (message, name) => {
        const opened = await openFile(message, name);
        return opened === undefined || opened.size > WHOLE_BYTES_MAX ? undefined : collected(opened.bytes());
    };
    const pictureOf: ThreadsStore["pictureOf"] = async (message, name, type) => {
        const sealer = await store.sealer();
        const slot = slotOf(store, sealer, message, name);
        return slot === undefined ? undefined : keptPicture(store, sealer, message, slot, type);
    };
    const keepPicture: ThreadsStore["keepPicture"] = async (message, name, type, bytes) => {
        const sealer = await store.sealer();
        const slot = slotOf(store, sealer, message, name);
        // Its thread was deleted while the picture was being made.
        if (slot === undefined) {
            return;
        }
        const kept = bytes === undefined ? NO_PICTURE : type;
        const data = sealer.sealBytes(bytes ?? new Uint8Array(), sealedFor.picture(message, slot, kept));
        db.prepare("INSERT OR REPLACE INTO picture (message, slot, type, data) VALUES (?, ?, ?, ?)").run(message, slot, kept, data);
    };
    return { fileOf, openFile, pictureOf, keepPicture };
};

// `large` holds what does not fit a row; a store opened without it (a suite's, an import's) lists such files and reads none.
export const sqliteThreadsStore = (store: S2sDb, large?: LargeFiles): ThreadsStore => {
    const reads = threadReads(store.db);
    const read = async (row: ThreadRow | undefined): Promise<ThreadRecord | undefined> =>
        row === undefined ? undefined : recordOf(row, reads.messageRows("SELECT * FROM message WHERE thread = ? ORDER BY sent_at, rowid", row.id), await store.sealer());
    const get = async (id: string): Promise<ThreadRecord | undefined> => (ENTRY_ID.test(id) ? read(reads.threadRow(id)) : undefined);
    return {
        ...threadChanges(store, reads, large),
        ...threadFiles(store, reads, large),
        list: async () => {
            const sealer = await store.sealer();
            const byThread = Map.groupBy(reads.messageRows("SELECT * FROM message ORDER BY sent_at, rowid"), (row) => row.thread);
            return reads.allThreads().map((row) => recordOf(row, byThread.get(row.id) ?? [], sealer));
        },
        get,
        byWire: async (contact, wire) => read(reads.byWireRow(contact, wire)),
        wrote: async (contact, chat) => {
            const sealer = await store.sealer();
            return reads
                .messageRows("SELECT message.* FROM message JOIN thread ON thread.id = message.thread WHERE thread.contact = ? AND message.direction = 'out' ORDER BY message.sent_at DESC", contact)
                .some((row) => {
                    const by = messageOf(row, sealer)?.by;
                    return by?.kind === "conversation" && by.id === chat;
                });
        },
        ofMessage: async (message) => {
            const row = reads.messageRow(message);
            return row === undefined ? undefined : get(row.thread);
        },
        placed: async (message) => {
            const row = reads.messageRow(message);
            const held = row === undefined ? undefined : reads.threadRow(row.thread);
            if (row === undefined || held === undefined) {
                return undefined;
            }
            const sealer = await store.sealer();
            const opened = messageOf(row, sealer);
            const { messages: _none, ...thread } = recordOf(held, [], sealer);
            return opened === undefined ? undefined : { thread, message: opened };
        },
    };
};

/**
 * A thread as builds before s2s.db kept it, into the database under its own id, its messages sealed with the files each
 * had: what the step that moves them does (store/s2s-import.ts). A message already held keeps what is held; a thread whose
 * wire id its contact already has here takes its messages into that one.
 */
export const putImportedThread = (store: S2sDb, sealer: AtRestSealer, thread: ThreadRecord, filesOf: (message: string) => readonly StoredFile[]): void => {
    const { db } = store;
    const reads = threadReads(db);
    const writes = threadWrites(db);
    immediateTransaction(db, () => {
        const held = reads.byWireRow(thread.contact, thread.wire) ?? reads.threadRow(thread.id);
        const id = held?.id ?? thread.id;
        if (held === undefined) {
            const sealed = sealer.sealText(JSON.stringify({ ...opt("subject", thread.subject), ...opt("legacy", thread.legacy) }), sealedFor.thread(id));
            db.prepare("INSERT INTO thread (id, contact, wire, created_at, sealed) VALUES (?, ?, ?, ?, ?)").run(id, thread.contact, thread.wire, thread.createdAt, sealed);
        }
        for (const message of thread.messages.filter((each) => reads.messageRow(each.id) === undefined)) {
            writes.putMessage(sealer, id, message, filesOf(message.id), undefined);
        }
    });
};

/** A message's files as the thread lists them. */
export const attachmentsOf = (files: readonly StoredOne[]): S2sAttachmentMeta[] =>
    files.map((file) => ({ name: file.name, size: "bytes" in file ? file.bytes.byteLength : file.size }));
