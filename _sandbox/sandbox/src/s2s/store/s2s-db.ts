import { access } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { IN_MEMORY, immediateTransaction, openSqlite } from "@intentic/base/sqlite";
import { type AtRestSealer, loadAtRestSealer } from "../../store/encryption/at-rest.js";
import { type DatabasesIn, headerSchemaVersion, migrateSqlite, type SqliteStep, targetVersion } from "../../store/evolution/sqlite-migrations.js";
import { defineStep } from "../../store/evolution/state-steps.js";

// THE MESSAGE STORE: one SQLite database on the history volume holding the
// threads, their messages and files, the envelopes received, the envelope ids already taken, and the outbox. A column is
// in the clear only when it is what an envelope's header already shows on the wire (which contact, which thread, which
// kind, when) or this sandbox's own bookkeeping (read, delivery); everything a message says, its files' names included,
// is sealed under the sandbox's at-rest key (store/encryption/at-rest.ts) and opened in memory when it is read. Each
// sealed value's purpose names its row, so a value moved to another row does not open there. A received envelope is
// kept whole, sealed, beside its message with the body key it opened under, so it opens again after this sandbox's own
// key set has rotated away and its signature can still be checked. Its files are kept a second time, each sealed in a row of
// its own: read out of the envelope, one file of a few hundred bytes meant opening every other file sent with it, over half a
// second on the thread that serves every request (2026-12-23). With no at-rest key configured, values are stored as
// they are, as every at-rest store does.
//
// Read and written on its file, unlike the conversations' database (store/memory/memory-database.ts): it keeps every
// envelope, file and picture for good, so memory would hold them all for as long as the daemon runs, and it promises that
// what was deleted is zeroed in the file and gone from its log, which a file written from memory a moment later is not yet.

// Spelled where it is joined, as every /history path is, so the state table's coverage test sees it built.
export const s2sDbPath = (historyRoot: string): string => join(historyRoot, "s2s.db");

const SCHEMA = `
/* A thread: the contact it is with and the id both sides name it by on the wire; sealed: its subject, and the sender
   from before contacts a legacy thread names. */
CREATE TABLE IF NOT EXISTS thread (
    id TEXT PRIMARY KEY,
    contact TEXT NOT NULL,
    wire TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    sealed TEXT NOT NULL,
    UNIQUE (contact, wire)
) STRICT;

/* A message, received or sent. Sealed: what it says (subject, text, its files' names and sizes, the person it travelled
   for, who here sent it, an attestation's claims). envelope_key: a received one's body key, sealed. delivery: a sent
   one's, as JSON. */
CREATE TABLE IF NOT EXISTS message (
    id TEXT PRIMARY KEY,
    thread TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
    kind TEXT NOT NULL,
    reply_to TEXT,
    sent_at INTEGER NOT NULL,
    received_at INTEGER,
    read INTEGER NOT NULL,
    delivery TEXT CHECK (delivery IS NULL OR json_valid(delivery)),
    their_read_at INTEGER,
    envelope_key TEXT,
    sealed TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS message_thread ON message(thread, sent_at);

/* A received message's envelope as it arrived, sealed whole: its header names the person a person-scoped contact
   carried it for, which is no business of a copy of the disk. */
CREATE TABLE IF NOT EXISTS envelope (
    message TEXT PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE,
    sealed TEXT NOT NULL
) STRICT;

/* A message's file by its place among them, its name and size and its bytes sealed. A received message filed while its
   files were read from its envelope alone has none until one of them is first asked for (threads-store.ts). */
CREATE TABLE IF NOT EXISTS file (
    message TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
    slot INTEGER NOT NULL,
    meta TEXT NOT NULL,
    data BLOB NOT NULL,
    PRIMARY KEY (message, slot)
) STRICT;

/* The envelope ids already taken (admission step 2), each for thirty days. */
CREATE TABLE IF NOT EXISTS seen (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS seen_at ON seen(at);

/* What waits to be delivered, or was let go undelivered. Sealed: who it goes to, its payload and its thread. */
CREATE TABLE IF NOT EXISTS outbox (
    id TEXT PRIMARY KEY,
    contact TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('waiting', 'undelivered')),
    first_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL,
    next_at INTEGER NOT NULL,
    ended_at INTEGER,
    last_error TEXT,
    sealed TEXT NOT NULL
) STRICT;

/* A waiting message's files in the order they were filed, name and bytes sealed. */
CREATE TABLE IF NOT EXISTS outbox_file (
    entry TEXT NOT NULL REFERENCES outbox(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    meta TEXT NOT NULL,
    data BLOB NOT NULL,
    PRIMARY KEY (entry, position)
) STRICT;
`;

// Every version after the baseline, append-only (store/evolution/sqlite-migrations.ts).
const S2S_DB_STEPS: readonly SqliteStep[] = [
    {
        // A picture a message carries, or a frame of its video, at the size a conversation draws it, sealed like the file it
        // was made from and gone with it. `type` is what it is encoded as, or `none` (no bytes) for a file there is nothing
        // smaller to draw of. Made again from the file whenever it is missing, so no bundle carries it.
        describe: "adds the pictures of a message at the size a conversation draws them",
        up: (db) =>
            db.exec(`CREATE TABLE IF NOT EXISTS picture (
                message TEXT NOT NULL,
                slot INTEGER NOT NULL,
                type TEXT NOT NULL,
                data BLOB NOT NULL,
                PRIMARY KEY (message, slot, type),
                FOREIGN KEY (message, slot) REFERENCES file(message, slot) ON DELETE CASCADE
            ) STRICT`),
    },
    {
        // Store metadata (currently `resealed_key_id`), so boot reseals skip scanning every BLOB table when the at-rest
        // key has not changed since the last complete reseal (measured 556 ms on daemon boot).
        describe: "adds store metadata for tracking the at-rest key id already sealed under",
        up: (db) =>
            db.exec(`CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            ) STRICT`),
    },
];

// The upgrade as a boot step, under its journal, with the database copied aside first (conversations-db.ts
// conversationsSchemaStep says why); opening the database below takes any step this missed.
export const s2sSchemaStep = defineStep({
    id: "s2s-db-schema",
    describe: "upgrades the message database schema",
    plan: async ({ roots }) => {
        const path = s2sDbPath(roots.history);
        const from = await headerSchemaVersion(path);
        if (from === undefined || Math.max(from, 1) >= targetVersion(S2S_DB_STEPS)) {
            return undefined;
        }
        return {
            changes: S2S_DB_STEPS.slice(Math.max(from, 1) - 1).map((step) => step.describe),
            writes: new Map(),
            touches: [path, `${path}-wal`, `${path}-shm`],
            effect: () => {
                openS2sDb(roots.history).db.close();
                return Promise.resolve();
            },
        };
    },
});

// What each sealed value is sealed for: its table, its column and its row, so a value copied into another row does not
// open there.
export const sealedFor = {
    thread: (id: string): string => `s2s.db:thread:${id}`,
    message: (id: string): string => `s2s.db:message:${id}`,
    envelopeKey: (id: string): string => `s2s.db:envelope-key:${id}`,
    envelope: (message: string): string => `s2s.db:envelope:${message}`,
    fileMeta: (message: string, slot: number): string => `s2s.db:file-meta:${message}/${slot}`,
    file: (message: string, slot: number): string => `s2s.db:file:${message}/${slot}`,
    picture: (message: string, slot: number, type: string): string => `s2s.db:picture:${message}/${slot}/${type}`,
    outbox: (id: string): string => `s2s.db:outbox:${id}`,
    outboxFileMeta: (entry: string, position: number): string => `s2s.db:outbox-file-meta:${entry}/${position}`,
    outboxFile: (entry: string, position: number): string => `s2s.db:outbox-file:${entry}/${position}`,
} as const;

type Row = Record<string, SQLInputValue>;

// One sealed column: its table, the columns naming a row, and the purpose a row's value is sealed for.
interface SealedColumn {
    readonly table: string;
    readonly keys: readonly string[];
    readonly column: string;
    readonly bytes: boolean;
    readonly purpose: (row: Row) => string;
}

const text = (row: Row, column: string): string => String(row[column] ?? "");
const int = (row: Row, column: string): number => Number(row[column] ?? 0);

const SEALED_COLUMNS: readonly SealedColumn[] = [
    { table: "thread", keys: ["id"], column: "sealed", bytes: false, purpose: (row) => sealedFor.thread(text(row, "id")) },
    { table: "message", keys: ["id"], column: "sealed", bytes: false, purpose: (row) => sealedFor.message(text(row, "id")) },
    { table: "message", keys: ["id"], column: "envelope_key", bytes: false, purpose: (row) => sealedFor.envelopeKey(text(row, "id")) },
    { table: "envelope", keys: ["message"], column: "sealed", bytes: false, purpose: (row) => sealedFor.envelope(text(row, "message")) },
    { table: "file", keys: ["message", "slot"], column: "meta", bytes: false, purpose: (row) => sealedFor.fileMeta(text(row, "message"), int(row, "slot")) },
    { table: "file", keys: ["message", "slot"], column: "data", bytes: true, purpose: (row) => sealedFor.file(text(row, "message"), int(row, "slot")) },
    {
        table: "picture",
        keys: ["message", "slot", "type"],
        column: "data",
        bytes: true,
        purpose: (row) => sealedFor.picture(text(row, "message"), int(row, "slot"), text(row, "type")),
    },
    { table: "outbox", keys: ["id"], column: "sealed", bytes: false, purpose: (row) => sealedFor.outbox(text(row, "id")) },
    {
        table: "outbox_file",
        keys: ["entry", "position"],
        column: "meta",
        bytes: false,
        purpose: (row) => sealedFor.outboxFileMeta(text(row, "entry"), int(row, "position")),
    },
    { table: "outbox_file", keys: ["entry", "position"], column: "data", bytes: true, purpose: (row) => sealedFor.outboxFile(text(row, "entry"), int(row, "position")) },
];

// Parent before child, the order rows are copied in. `picture` is left out: it is made again from the files.
const S2S_TABLES = ["thread", "message", "envelope", "file", "seen", "outbox", "outbox_file"] as const;

export interface S2sDb {
    readonly db: DatabaseSync;
    // The at-rest key files as they stand now, read once for one operation's values.
    readonly sealer: () => Promise<AtRestSealer>;
}

const RESEALED_KEY_META = "resealed_key_id";

const readResealedKeyId = (db: DatabaseSync): string | undefined => {
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(RESEALED_KEY_META) as { value?: unknown } | undefined;
    return typeof row?.value === "string" ? row.value : undefined;
};

const writeResealedKeyId = (db: DatabaseSync, keyId: string): void => {
    db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(RESEALED_KEY_META, keyId);
};

const clearResealedKeyId = (db: DatabaseSync): void => {
    db.prepare("DELETE FROM meta WHERE key = ?").run(RESEALED_KEY_META);
};

// Wraps an unkeyed sealer so any plaintext write clears `resealed_key_id`, ensuring a key configured later always
// triggers a full reseal. Keyed sealers pass straight through with zero overhead.
const trackingSealer = (db: DatabaseSync, raw: AtRestSealer): AtRestSealer => {
    if (raw.keyId !== undefined) {
        return raw;
    }
    let cleared = false;
    const markUnsealed = (): void => {
        if (!cleared) {
            cleared = true;
            clearResealedKeyId(db);
        }
    };
    return {
        ...raw,
        sealText: (textValue, purpose) => {
            markUnsealed();
            return raw.sealText(textValue, purpose);
        },
        sealBytes: (bytes, purpose) => {
            markUnsealed();
            return raw.sealBytes(bytes, purpose);
        },
    };
};

export const openS2sDb = (historyRoot: string, databases: DatabasesIn = "volume"): S2sDb => {
    const db = openSqlite(databases === "memory" ? IN_MEMORY : s2sDbPath(historyRoot));
    // A value rewritten (sealed again, a thread removed) leaves no copy of what it was in a freed page of the file.
    db.exec("PRAGMA secure_delete = ON");
    migrateSqlite(db, SCHEMA, S2S_DB_STEPS);
    return { db, sealer: async () => trackingSealer(db, await loadAtRestSealer()) };
};

type Change = (value: string | Uint8Array, purpose: string) => string | Uint8Array | undefined;

// The rows of a sealed column a rewrite visits: every one, or only those not sealed under the key a prefix names.
type Filter = { readonly sql: string; readonly values: readonly SQLInputValue[] };
const EVERY_ROW: Filter = { sql: "", values: [] };
const notUnder = (sealed: SealedColumn, prefix: AtRestSealer["sealedPrefix"]): Filter => {
    if (prefix === undefined) {
        return EVERY_ROW;
    }
    const start = sealed.bytes ? prefix.bytes : prefix.text;
    return { sql: ` AND substr(${sealed.column}, 1, ?) <> ?`, values: [start.length, start] };
};

// One value, by its row, `change` applied: undefined leaves it as it is.
const changedValue = (value: SQLInputValue | undefined, change: Change, purpose: string): string | Uint8Array | undefined => {
    if (value instanceof Uint8Array) {
        return change(value, purpose);
    }
    return value === undefined || value === null ? undefined : change(String(value), purpose);
};

// Rewrites every sealed value `change` answers a new one for, one value at a time (an attachment can be megabytes), in
// transactions of a few hundred. Answers how many it rewrote.
const REWRITE_BATCH = 200;
const rewriteSealed = (db: DatabaseSync, change: Change, filter: (sealed: SealedColumn) => Filter): number => {
    let changed = 0;
    for (const sealed of SEALED_COLUMNS) {
        const where = sealed.keys.map((key) => `${key} = ?`).join(" AND ");
        const { sql, values } = filter(sealed);
        const keys = db.prepare(`SELECT ${sealed.keys.join(", ")} FROM ${sealed.table} WHERE ${sealed.column} IS NOT NULL${sql}`).all(...values);
        const read = db.prepare(`SELECT ${sealed.column} AS value FROM ${sealed.table} WHERE ${where}`);
        const update = db.prepare(`UPDATE ${sealed.table} SET ${sealed.column} = ? WHERE ${where}`);
        for (let start = 0; start < keys.length; start += REWRITE_BATCH) {
            immediateTransaction(db, () => {
                for (const row of keys.slice(start, start + REWRITE_BATCH)) {
                    const named = sealed.keys.map((key) => row[key] ?? null);
                    const next = changedValue(read.get(...named)?.["value"], change, sealed.purpose(row));
                    if (next !== undefined) {
                        update.run(next, ...named);
                        changed += 1;
                    }
                }
            });
        }
    }
    return changed;
};

const openAndSeal =
    (sealer: AtRestSealer): Change =>
    (value, purpose) =>
        value instanceof Uint8Array ? sealer.sealBytes(sealer.openBytes(value, purpose), purpose) : sealer.sealText(sealer.openText(value, purpose), purpose);

/**
 * Seals under the current at-rest key every value that is not already: values stored plain before a key was configured,
 * and values sealed under the previous key during a rotation. Asks the database only for those, so a boot with nothing
 * to seal again reads no value. With no key configured it changes nothing. Answers how many values it sealed again.
 */
export const resealS2sDb = (store: S2sDb, sealer: AtRestSealer): number => {
    if (sealer.keyId === undefined) {
        return 0;
    }
    if (readResealedKeyId(store.db) === sealer.keyId) {
        return 0;
    }
    const changed = rewriteSealed(store.db, openAndSeal(sealer), (sealed) => notUnder(sealed, sealer.sealedPrefix));
    writeResealedKeyId(store.db, sealer.keyId);
    if (changed > 0) {
        // What the values were stays in the WAL's frames until they are copied back and the log emptied.
        store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    }
    return changed;
};

/** resealS2sDb over the database on a history volume, when there is one: the boot's pass beside migrateAtRestStores. */
export const resealS2sDbAt = async (historyRoot: string): Promise<number> => {
    // no database yet is nothing to seal again, the answer for a sandbox that never held a message.
    if (!(await access(s2sDbPath(historyRoot)).then(() => true, () => false))) {
        return 0;
    }
    const store = openS2sDb(historyRoot);
    try {
        return resealS2sDb(store, await store.sealer());
    } finally {
        store.db.close();
    }
};

/**
 * A copy of the database with every sealed value opened, for a bundle: the sandbox it lands in has neither this one's
 * at-rest key nor its identity, so what it carries must be readable there, where `adoptS2sSnapshot` seals it again.
 * `target` is a path nothing stands at yet (a bundle's scratch directory), as VACUUM INTO requires. Throws when a value
 * does not open.
 */
export const snapshotS2sOpened = (store: S2sDb, sealer: AtRestSealer, target: string): void => {
    store.db.prepare("VACUUM INTO ?").run(target);
    const copy = openSqlite(target);
    try {
        copy.exec("DELETE FROM picture");
        copy.exec("DELETE FROM meta");
        rewriteSealed(copy, (value, purpose) => (value instanceof Uint8Array ? sealer.openBytes(value, purpose) : sealer.openText(value, purpose)), () => EVERY_ROW);
        copy.exec("PRAGMA journal_mode = DELETE");
    } finally {
        copy.close();
    }
};

// A row of an opened snapshot with each of its sealed columns sealed under this sandbox's key.
const sealedRowOf = (row: Row, columns: readonly SealedColumn[], sealer: AtRestSealer): Row =>
    Object.fromEntries(
        Object.entries(row).map(([name, value]) => {
            const sealed = columns.find((column) => column.column === name);
            if (sealed === undefined || value === null || value === undefined) {
                return [name, value];
            }
            return [name, value instanceof Uint8Array ? sealer.sealBytes(value, sealed.purpose(row)) : sealer.sealText(String(value), sealed.purpose(row))];
        }),
    );

// Inserts one row unless its key is already held; answers whether it was.
const insertIfAbsent = (db: DatabaseSync, table: string, row: Row): boolean => {
    const names = Object.keys(row);
    const inserted = db.prepare(`INSERT OR IGNORE INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...names.map((name) => row[name] ?? null));
    return Number(inserted.changes) > 0;
};

// An arriving row as it lands here: a thread this database already holds under another id (the same contact and wire)
// takes the arriving one's messages, so they land in it rather than failing for a thread that is not there.
const landedRowOf = (db: DatabaseSync, table: string, row: Row, threads: Map<string, string>): Row | undefined => {
    if (table === "thread") {
        const held = db.prepare("SELECT id FROM thread WHERE contact = ? AND wire = ?").get(row["contact"] ?? null, row["wire"] ?? null)?.["id"];
        if (held !== undefined && held !== null && String(held) !== text(row, "id")) {
            threads.set(text(row, "id"), String(held));
            return undefined;
        }
        return row;
    }
    return table === "message" ? { ...row, thread: threads.get(text(row, "thread")) ?? row["thread"] ?? null } : row;
};

/**
 * The rows of an opened snapshot (snapshotS2sOpened), into this sandbox's database, sealed under its own key. A row whose
 * key this database already holds keeps this database's. Answers how many rows were added.
 */
export const adoptS2sSnapshot = (store: S2sDb, sealer: AtRestSealer, snapshot: string): number => {
    const arrived = openSqlite(snapshot, { readOnly: true });
    try {
        return immediateTransaction(store.db, () => {
            if (sealer.keyId === undefined) {
                clearResealedKeyId(store.db);
            }
            let added = 0;
            const threads = new Map<string, string>();
            for (const table of S2S_TABLES) {
                const columns = SEALED_COLUMNS.filter((sealed) => sealed.table === table);
                for (const row of arrived.prepare(`SELECT * FROM ${table}`).all()) {
                    const landed = landedRowOf(store.db, table, row, threads);
                    added += landed !== undefined && insertIfAbsent(store.db, table, sealedRowOf(landed, columns, sealer)) ? 1 : 0;
                }
            }
            return added;
        });
    } finally {
        arrived.close();
    }
};
