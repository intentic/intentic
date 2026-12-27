// A node:sqlite database opened the way every store here opens one, and its writes grouped under one lock.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

// A database that lives and dies with its handle: the same schema and SQL, for a test that must not touch disk.
export const IN_MEMORY = ":memory:";

// How long a statement waits on another connection's write lock: one transaction's milliseconds, so a hang bound, not a latency.
const BUSY_TIMEOUT_MS = 5_000;

export interface SqliteOptions {
    readonly readOnly?: boolean;
    /** For a new file alone: one that has been written keeps the page size it was made with. SQLite's own is 4 KB. */
    readonly pageBytes?: number;
}

// WAL, so a reader never waits on a writer; NORMAL, since under WAL a crash loses no committed transaction, only power loss can.
export const openSqlite = (path: string, options: SqliteOptions = {}): DatabaseSync => {
    const memory = path === IN_MEMORY;
    if (!memory && options.readOnly !== true) {
        mkdirSync(dirname(path), { recursive: true });
    }
    const db = new DatabaseSync(path, { readOnly: options.readOnly === true });
    // Foreign keys are per connection and off unless asked; the timeout is set before anything below needs a lock.
    db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
    if (options.pageBytes !== undefined) {
        // Ahead of the log's first write, which fixes it.
        db.exec(`PRAGMA page_size = ${options.pageBytes};`);
    }
    if (!memory && options.readOnly !== true) {
        // The log is cut to nothing each time SQLite starts it over, rather than overwritten from the start (2026-12-26): its
        // frames cross disk blocks, so once the kernel dropped the old log from memory every commit first read a block of it
        // back, and on a busy disk held the sandbox daemon's one thread for up to 0.9 s.
        db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA journal_size_limit = 0;");
    }
    return db;
};

// All of `work` or none of it: an open transaction is joined, so the outermost caller's covers it.
export const immediateTransaction = <T>(db: DatabaseSync, work: () => T): T => {
    if (db.isTransaction) {
        return work();
    }
    // IMMEDIATE takes the write lock up front, so a second writer waits at BEGIN instead of failing at its first write.
    db.exec("BEGIN IMMEDIATE");
    try {
        const result = work();
        // An await inside would let unrelated statements run inside this transaction, and commit them with it.
        if (result instanceof Promise) {
            throw new TypeError("a transaction's work must be synchronous");
        }
        db.exec("COMMIT");
        return result;
    } catch (error) {
        // SQLite has already rolled back after some failures (a full disk, an I/O error); a second ROLLBACK would bury why.
        if (db.isTransaction) {
            db.exec("ROLLBACK");
        }
        throw error;
    }
};
