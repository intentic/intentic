import type { SQLInputValue, StatementSync } from "node:sqlite";
import { immediateTransaction, openSqlite } from "@intentic/base/sqlite";

// The store's one SQLite file, opened and versioned, and the handle its parts (people, messages, directory) share.

const SCHEMA_VERSION = "1";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS contacts (
    jid TEXT PRIMARY KEY,
    phone TEXT,
    lid TEXT,
    name TEXT,
    notify TEXT,
    verified TEXT,
    username TEXT
);
CREATE TABLE IF NOT EXISTS lid_map (lid TEXT PRIMARY KEY, phone TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS lid_map_phone ON lid_map(phone);
CREATE TABLE IF NOT EXISTS chats (jid TEXT PRIMARY KEY, name TEXT, kind TEXT NOT NULL, last_at INTEGER);
CREATE TABLE IF NOT EXISTS messages (
    chat TEXT NOT NULL,
    id TEXT NOT NULL,
    from_me INTEGER NOT NULL,
    author TEXT,
    author_name TEXT,
    text TEXT NOT NULL,
    ts INTEGER NOT NULL,
    raw TEXT,
    PRIMARY KEY (chat, id)
);
CREATE INDEX IF NOT EXISTS messages_chat_ts ON messages(chat, ts);
CREATE INDEX IF NOT EXISTS messages_id ON messages(id);
`;

// One SQL statement at a time, each prepared once. A read names the row type its columns make.
export interface StoreDb {
    readonly run: (sql: string, ...values: SQLInputValue[]) => void;
    readonly first: <Row>(sql: string, ...values: SQLInputValue[]) => Row | undefined;
    readonly all: <Row>(sql: string, ...values: SQLInputValue[]) => Row[];
    // All of `work`'s writes or none of them.
    readonly transaction: (work: () => void) => void;
}

// What a session's upkeep notes about itself, beside the account's data.
export interface StoreMeta {
    readonly meta: (key: string) => string | undefined;
    readonly setMeta: (key: string, value: string) => void;
    readonly close: () => void;
}

export const openStoreDb = (path: string): StoreDb & StoreMeta => {
    const sqlite = openSqlite(path);
    const statements = new Map<string, StatementSync>();
    const stmt = (sql: string): StatementSync => {
        let statement = statements.get(sql);
        if (statement === undefined) {
            statement = sqlite.prepare(sql);
            statements.set(sql, statement);
        }
        return statement;
    };
    let closed = false;
    const db: StoreDb & StoreMeta = {
        run: (sql, ...values) => void stmt(sql).run(...values),
        // SAFETY: SCHEMA above declares every column, and each caller's Row names the columns its own SELECT lists.
        first: <Row>(sql: string, ...values: SQLInputValue[]) => stmt(sql).get(...values) as Row | undefined,
        // SAFETY: as `first`.
        all: <Row>(sql: string, ...values: SQLInputValue[]) => stmt(sql).all(...values) as Row[],
        transaction: (work) => immediateTransaction(sqlite, work),
        meta: (key) => db.first<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)?.value,
        setMeta: (key, value) =>
            db.run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value),
        close: () => {
            if (!closed) {
                closed = true;
                sqlite.close();
            }
        },
    };
    sqlite.exec(SCHEMA);
    const version = db.meta("schema_version");
    if (version === undefined) {
        db.setMeta("schema_version", SCHEMA_VERSION);
    } else if (version !== SCHEMA_VERSION) {
        db.close();
        throw new Error(`whatsapp store schema ${version} != ${SCHEMA_VERSION}`);
    }
    return db;
};
