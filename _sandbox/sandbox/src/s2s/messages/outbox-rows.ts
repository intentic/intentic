import { parseJsonOr } from "@intentic/base/json";
import { immediateTransaction } from "@intentic/base/sqlite";
import { z } from "zod";
import { opt } from "../../opt.js";
import type { AtRestSealer } from "../../store/encryption/at-rest.js";
import { type S2sDb, sealedFor } from "../store/s2s-db.js";
import { type OutboxEntry, OutboxEntrySchema } from "./outbox-entry.js";

// THE OUTBOX'S ROWS in s2s.db (store/s2s-db.ts): one per entry, its state and schedule in the clear, who it goes to and
// what it carries sealed under the at-rest key; a waiting message's files sealed beside it until it is delivered or let go.

export interface OutboxFile {
    readonly name: string;
    readonly bytes: Buffer;
}

export interface OutboxRows {
    readonly read: (id: string) => Promise<OutboxEntry | undefined>;
    readonly list: () => Promise<readonly OutboxEntry[]>;
    // How many entries wait, without opening any.
    readonly waiting: () => number;
    // A new entry and its files, together.
    readonly insert: (entry: OutboxEntry, files: readonly OutboxFile[]) => Promise<void>;
    // An entry as an attempt left it; its files stay.
    readonly write: (entry: OutboxEntry) => Promise<void>;
    readonly remove: (id: string) => Promise<void>;
    // Its files gone, the entry kept (let go undelivered, listed with its reason for a while).
    readonly unstage: (id: string) => Promise<void>;
    // Its files, in the order they were filed, as a message's attachments carry them.
    readonly staged: (id: string) => Promise<{ name: string; data: string }[]>;
}

const RowSchema = z.object({
    id: z.string(),
    contact: z.string(),
    state: z.string(),
    first_at: z.number(),
    attempts: z.number(),
    next_at: z.number(),
    ended_at: z.number().nullable(),
    last_error: z.string().nullable(),
    sealed: z.string(),
});
type Row = z.infer<typeof RowSchema>;
const SealedSchema = z.record(z.string(), z.unknown()).catch({});
const FileRowSchema = z.object({ position: z.number(), meta: z.string(), data: z.instanceof(Uint8Array) });
const FileMetaSchema = z.object({ name: z.string() });

const entryOf = (row: Row, sealer: AtRestSealer): OutboxEntry | undefined => {
    const sealed = SealedSchema.parse(parseJsonOr(sealer.openText(row.sealed, sealedFor.outbox(row.id)), undefined));
    const parsed = OutboxEntrySchema.safeParse({
        ...sealed,
        contact: row.contact,
        state: row.state,
        firstAt: row.first_at,
        attempts: row.attempts,
        nextAt: row.next_at,
        ...opt("endedAt", row.ended_at ?? undefined),
        ...opt("lastError", row.last_error ?? undefined),
    });
    return parsed.success ? { ...parsed.data, id: row.id } : undefined;
};

// An entry's clear columns, and the rest of it sealed.
const columnsOf = (entry: OutboxEntry, sealer: AtRestSealer) => {
    const { id, contact, state, firstAt, attempts, nextAt, endedAt, lastError, ...carried } = entry;
    return [id, contact, state, firstAt, attempts, nextAt, endedAt ?? null, lastError ?? null, sealer.sealText(JSON.stringify(carried), sealedFor.outbox(id))] as const;
};

export const sqliteOutboxRows = (store: S2sDb): OutboxRows => {
    const { db } = store;
    const rows = (sql: string, ...values: string[]): Row[] => db.prepare(sql).all(...values).flatMap((row) => RowSchema.safeParse(row).data ?? []);
    const put = (sealer: AtRestSealer, entry: OutboxEntry): void => {
        db.prepare(
            `INSERT INTO outbox (id, contact, state, first_at, attempts, next_at, ended_at, last_error, sealed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET contact = excluded.contact, state = excluded.state, first_at = excluded.first_at, attempts = excluded.attempts,
             next_at = excluded.next_at, ended_at = excluded.ended_at, last_error = excluded.last_error, sealed = excluded.sealed`,
        ).run(...columnsOf(entry, sealer));
    };
    return {
        read: async (id) => {
            const [row] = rows("SELECT * FROM outbox WHERE id = ?", id);
            return row === undefined ? undefined : entryOf(row, await store.sealer());
        },
        list: async () => {
            const sealer = await store.sealer();
            return rows("SELECT * FROM outbox ORDER BY id").flatMap((row) => entryOf(row, sealer) ?? []);
        },
        waiting: () => Number(db.prepare("SELECT count(*) AS n FROM outbox WHERE state = 'waiting'").get()?.["n"] ?? 0),
        insert: async (entry, files) => {
            const sealer = await store.sealer();
            immediateTransaction(db, () => {
                put(sealer, entry);
                const insert = db.prepare("INSERT OR REPLACE INTO outbox_file (entry, position, meta, data) VALUES (?, ?, ?, ?)");
                files.forEach((file, position) =>
                    insert.run(
                        entry.id,
                        position,
                        sealer.sealText(JSON.stringify({ name: file.name }), sealedFor.outboxFileMeta(entry.id, position)),
                        sealer.sealBytes(file.bytes, sealedFor.outboxFile(entry.id, position)),
                    ),
                );
            });
        },
        write: async (entry) => put(await store.sealer(), entry),
        remove: async (id) => {
            db.prepare("DELETE FROM outbox WHERE id = ?").run(id);
        },
        unstage: async (id) => {
            db.prepare("DELETE FROM outbox_file WHERE entry = ?").run(id);
        },
        staged: async (id) => {
            const sealer = await store.sealer();
            return db
                .prepare("SELECT position, meta, data FROM outbox_file WHERE entry = ? ORDER BY position")
                .all(id)
                .flatMap((row) => FileRowSchema.safeParse(row).data ?? [])
                .flatMap((file) => {
                    const name = FileMetaSchema.safeParse(parseJsonOr(sealer.openText(file.meta, sealedFor.outboxFileMeta(id, file.position)), undefined)).data?.name;
                    return name === undefined ? [] : [{ name, data: sealer.openBytes(file.data, sealedFor.outboxFile(id, file.position)).toString("base64") }];
                });
        },
    };
};
