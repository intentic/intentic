import { existsSync, renameSync } from "node:fs";
import { constants, DatabaseSync } from "node:sqlite";
import { errorMessage } from "@intentic/base/errors";
import { IN_MEMORY, immediateTransaction, openSqlite } from "@intentic/base/sqlite";
import { sqlIdentifier } from "@intentic/sandbox-run/quote";

// The file of a database whose owner holds it in memory (memory-database.ts), brought level with that memory. It runs on
// the store thread (kept-file-worker.ts), and on the main loop only where that thread cannot be kept running. The file
// has one writer, so what memory says is what the file is made to say.

// What became of a write. `astray`: the file did not hold what memory expected of it, so it has to be written whole.
export type Written =
    | { readonly ok: true; readonly astray: boolean }
    // Nothing of it is in the file. `damaged`: SQLite calls the file itself broken, so it can only be made again.
    | { readonly ok: false; readonly reason: string; readonly damaged: boolean };

export interface KeptFile {
    // One changeset (node:sqlite's Session), all of it or none.
    readonly write: (changes: Uint8Array) => Written;
    // Every row as `image` (a serialized database) has it. `aside`: the file there now goes to that name first, once: asked
    // again after a failure, what stands there is the new file's beginnings, and the name is taken by the one worth keeping.
    readonly level: (image: Uint8Array, aside?: string) => Written;
    readonly close: () => void;
}

// Where an image says how its journal is kept: one taken of a WAL database says WAL, which a database in memory refuses.
const JOURNAL_FORMAT_BYTES = [18, 19] as const;
const ROLLBACK_JOURNAL = 1;

/** Loads a serialized database into an open one, over whatever that schema of it held. */
export const loadImage = (db: DatabaseSync, image: Uint8Array, dbName = "main"): void => {
    for (const at of JOURNAL_FORMAT_BYTES) {
        image[at] = ROLLBACK_JOURNAL;
    }
    db.deserialize(image, { dbName });
};

// The database file's two sidecars, which a move must take with it: a WAL database is the three of them.
export const SIDECARS = ["-wal", "-shm"] as const;

// Moves the file and its sidecars aside under one name, the sidecars first so that a failure never leaves a stale WAL
// beside the new file. The sidecars keep their suffixes, so the set-aside copy opens as the database it was. A file
// that will not move takes its sidecars back, so it is never parted from its log.
export const setAside = (path: string, aside: string): void => {
    // allow(daemon-sync-io): before the daemon serves (conversations-db-recovery.ts), or on the store thread.
    const moved = SIDECARS.filter((suffix) => existsSync(`${path}${suffix}`));
    for (const suffix of moved) {
        // allow(daemon-sync-io): as above.
        renameSync(`${path}${suffix}`, `${aside}${suffix}`);
    }
    try {
        // allow(daemon-sync-io): as above.
        renameSync(path, aside);
    } catch (error) {
        for (const suffix of moved) {
            // allow(daemon-sync-io): as above.
            renameSync(`${aside}${suffix}`, `${path}${suffix}`);
        }
        throw error;
    }
};

const { SQLITE_CHANGESET_CONFLICT, SQLITE_CHANGESET_DATA, SQLITE_CHANGESET_OMIT, SQLITE_CHANGESET_REPLACE } = constants;

// SQLite's primary result codes for a file that is not, or no longer, a sound database; an extended code's low byte.
const DAMAGED_CODES: readonly number[] = [11, 26];
const isDamage = (error: unknown): boolean => {
    const code = (error as { readonly errcode?: unknown } | null)?.errcode;
    return typeof code === "number" && DAMAGED_CODES.includes(code & 0xff);
};

const versionOf = (db: DatabaseSync, schema: string): number => Number(db.prepare(`PRAGMA ${schema}.user_version`).get()?.["user_version"] ?? 0);

// The tables of an attached schema, each with whether its rows have a rowid, whose order is the order they came in.
const tablesOf = (db: DatabaseSync, schema: string): { readonly name: string; readonly ordered: boolean }[] =>
    db
        .prepare("SELECT name, wr FROM pragma_table_list WHERE schema = ? AND type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all(schema)
        .map((row) => ({ name: String(row["name"]), ordered: row["wr"] === 0 }));

// Everything `image` holds into `main`: what of its schema is missing, then every row.
const copyWhole = (db: DatabaseSync): void => {
    const missing = db
        .prepare("SELECT sql FROM image.sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT IN (SELECT name FROM main.sqlite_schema) ORDER BY rowid")
        .all();
    for (const { sql } of missing) {
        db.exec(String(sql));
    }
    for (const { name, ordered } of tablesOf(db, "image")) {
        const table = sqlIdentifier(name);
        db.exec(`DELETE FROM main.${table}`);
        db.exec(`INSERT INTO main.${table} SELECT * FROM image.${table}${ordered ? " ORDER BY rowid" : ""}`);
    }
    // An AUTOINCREMENT column's count, which SQLite keeps in a table of its own once one exists.
    if (db.prepare("SELECT 1 FROM image.sqlite_schema WHERE name = 'sqlite_sequence'").get() !== undefined) {
        db.exec("DELETE FROM main.sqlite_sequence; INSERT INTO main.sqlite_sequence SELECT * FROM image.sqlite_sequence");
    }
    db.exec(`PRAGMA main.user_version = ${versionOf(db, "image")}`);
};

/**
 * `superseded`: whether the owner has written the file itself since handing this over (the process is ending), asked
 * once the file's lock is held, so an older write never lands on a newer one.
 */
export const keptFile = (path: string, superseded: () => boolean = () => false): KeptFile => {
    let open: DatabaseSync | undefined;
    const close = (): void => {
        const closing = open;
        open = undefined;
        try {
            closing?.close();
        } catch {
            // What it could not check back into the file stays in its log, which the next open reads.
        }
    };
    const file = (): DatabaseSync => {
        if (open === undefined) {
            open = openSqlite(path);
            // A cascade was carried out in memory and is in the changes, row by row; done again here it would find them gone.
            open.exec("PRAGMA foreign_keys = OFF");
        }
        return open;
    };
    // Opened afresh after a failure: a handle that met a full or failing disk is not trusted with the next try.
    const tried = (work: (db: DatabaseSync) => boolean): Written => {
        try {
            return { ok: true, astray: work(file()) };
        } catch (error) {
            close();
            return { ok: false, reason: errorMessage(error), damaged: isDamage(error) };
        }
    };
    return {
        write: (changes) =>
            tried((db) => {
                // SQLite passes over the changes of a table that is not there and calls that success.
                if (versionOf(db, "main") === 0) {
                    return true;
                }
                let astray = false;
                immediateTransaction(db, () => {
                    if (superseded()) {
                        return;
                    }
                    db.applyChangeset(changes, {
                        onConflict: (kind) => {
                            astray = true;
                            return kind === SQLITE_CHANGESET_DATA || kind === SQLITE_CHANGESET_CONFLICT ? SQLITE_CHANGESET_REPLACE : SQLITE_CHANGESET_OMIT;
                        },
                    });
                });
                return astray;
            }),
        level: (image, aside) =>
            tried(() => {
                // allow(daemon-sync-io): on the store thread, or on the main loop where no thread runs.
                if (aside !== undefined && !existsSync(aside)) {
                    close();
                    setAside(path, aside);
                }
                const db = file();
                db.prepare("ATTACH DATABASE ? AS image").run(IN_MEMORY);
                loadImage(db, image, "image");
                immediateTransaction(db, () => {
                    if (!superseded()) {
                        copyWhole(db);
                    }
                });
                db.exec("DETACH DATABASE image");
                return false;
            }),
        close,
    };
};

/** A standalone copy of a serialized database at `path`, where nothing may stand yet; free pages are left out of it. */
export const writeCopy = (image: Uint8Array, path: string): void => {
    const db = new DatabaseSync(IN_MEMORY);
    try {
        loadImage(db, image);
        db.prepare("VACUUM INTO ?").run(path);
    } finally {
        db.close();
    }
};

/** The database at `path` serialized, its log included. */
export const readImage = (path: string): Uint8Array => {
    const db = new DatabaseSync(path);
    try {
        return db.serialize();
    } finally {
        db.close();
    }
};
