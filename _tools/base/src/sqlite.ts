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

// SQLite's primary result code of an error it raised; an extended code keeps it in its low byte.
const resultCode = (error: unknown): number | undefined => {
    const code = (error as { readonly errcode?: unknown } | null)?.errcode;
    return typeof code === "number" ? code & 0xff : undefined;
};

// SQLITE_CORRUPT and SQLITE_NOTADB.
const DAMAGED_CODES: readonly (number | undefined)[] = [11, 26];
// SQLITE_IOERR, SQLITE_FULL and SQLITE_CANTOPEN.
const REFUSED_CODES: readonly (number | undefined)[] = [10, 13, 14];

/** Whether SQLite says the file itself is broken. A disk that refuses, and a lock held elsewhere, say nothing of the file. */
export const isSqliteDamage = (error: unknown): boolean => DAMAGED_CODES.includes(resultCode(error));

/** Whether the disk is what stopped SQLite: full, failing, or refusing a file. */
export const isSqliteRefusal = (error: unknown): boolean => REFUSED_CODES.includes(resultCode(error));

// WAL, so a reader never waits on a writer; NORMAL, since under WAL a crash loses no committed transaction, only power loss can.
const opened = (path: string, options: SqliteOptions, alone: boolean): DatabaseSync => {
    const onDisk = path !== IN_MEMORY && options.readOnly !== true;
    const db = new DatabaseSync(path, { readOnly: options.readOnly === true });
    try {
        // Foreign keys are per connection and off unless asked; the timeout is set before anything below needs a lock.
        db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
        if (alone) {
            // Ahead of the log's first use, which is what decides where its index is kept.
            db.exec("PRAGMA locking_mode = EXCLUSIVE;");
        }
        if (options.pageBytes !== undefined) {
            // Ahead of the log's first write, which fixes it.
            db.exec(`PRAGMA page_size = ${options.pageBytes};`);
        }
        if (onDisk) {
            // The log is cut to nothing each time SQLite starts it over, rather than overwritten from the start (2026-12-26): its
            // frames cross disk blocks, so once the kernel dropped the old log from memory every commit first read a block of it
            // back, and on a busy disk held the sandbox daemon's one thread for up to 0.9 s.
            db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA journal_size_limit = 0;");
        }
        return db;
    } catch (error) {
        db.close();
        throw error;
    }
};

/**
 * A FULL DISK STILL OPENS WHAT IS ON IT. A WAL database needs an index of its log beside it (`-shm`) before a row can be
 * read, and the last connection to close takes that file away: a database closed in order could not be opened again while
 * the disk was full, though every row was there. Opened by one connection alone it needs no such file, since SQLite then
 * keeps the index in memory; its writes fail until there is room, and succeed after. Another connection waits meanwhile,
 * so this is only for a disk that refused the ordinary way.
 */
export const openSqlite = (path: string, options: SqliteOptions = {}): DatabaseSync => {
    const onDisk = path !== IN_MEMORY && options.readOnly !== true;
    if (onDisk) {
        mkdirSync(dirname(path), { recursive: true });
    }
    try {
        return opened(path, options, false);
    } catch (error) {
        if (!onDisk || !isSqliteRefusal(error)) {
            throw error;
        }
        return opened(path, options, true);
    }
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
