import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { errorMessage } from "@intentic/base/errors";
import { IN_MEMORY, immediateTransaction, isSqliteDamage, openSqlite } from "@intentic/base/sqlite";
import { headerSchemaVersion, migrateSqlite, type SqliteStep, targetVersion } from "./evolution/sqlite-migrations.js";
import { defineStep } from "./evolution/state-steps.js";
import { loadImage } from "./memory/kept-file.js";
import { type MemoryDatabase, memoryDatabase, type MemoryDatabaseOptions } from "./memory/memory-database.js";

// The daemon's operational state that must agree with itself, one database beside the conversation units: the registry,
// and everything keyed by a conversation that must go when it goes, each such row cascading from its conversation's.
// Its schema evolves by numbered steps (sqlite-migrations.ts): SCHEMA below is version 1, CONVERSATIONS_STEPS every
// version after it, append-only, each adding what an older build can ignore.

// Its file on the history volume. Live, a WAL database is this file and its `-wal` and `-shm` siblings together, which is
// why nothing copies it as files (`snapshot`).
export const conversationsDbPath = (historyRoot: string): string => join(historyRoot, "conversations.db");

// Parent before child, the order rows are copied in and the order a reader walks them.
const CONVERSATION_TABLES = ["conversation", "conversation_repo", "checkpoint", "turn_journal", "watch", "fire_journal", "fire_journal_by_conversation", "fire_admission"] as const;

const SCHEMA = `
/* One row per conversation: its registry record (agents-store.ts) as JSON, less the repos its checkout carries. */
CREATE TABLE IF NOT EXISTS conversation (
    id TEXT PRIMARY KEY,
    record TEXT NOT NULL CHECK (json_valid(record))
) STRICT;

/* A worktree conversation's checkout per repo: the main-line base its branch stands on and the last land's provenance. */
CREATE TABLE IF NOT EXISTS conversation_repo (
    conversation_id TEXT NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    repo TEXT NOT NULL,
    base TEXT NOT NULL,
    landed_tip TEXT,
    landed_head TEXT,
    landed_at INTEGER,
    absorbed INTEGER,
    PRIMARY KEY (conversation_id, repo)
) STRICT;

/* What each of its messages can be put back to (turn-checkpoints.ts), by the message's position in the transcript. */
CREATE TABLE IF NOT EXISTS checkpoint (
    conversation_id TEXT NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
    message INTEGER NOT NULL,
    anchor TEXT NOT NULL CHECK (json_valid(anchor)),
    PRIMARY KEY (conversation_id, message)
) STRICT;

/* Its turn in flight, written with the entry that opens it and deleted once the turn's transcript is down. */
CREATE TABLE IF NOT EXISTS turn_journal (
    conversation_id TEXT PRIMARY KEY REFERENCES conversation(id) ON DELETE CASCADE,
    started_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL,
    turn TEXT NOT NULL CHECK (json_valid(turn)),
    session_id TEXT,
    parked TEXT CHECK (parked IS NULL OR json_valid(parked))
) STRICT;

/* Its armed or firing condition watches (watch-journal.ts). */
CREATE TABLE IF NOT EXISTS watch (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
    entry TEXT NOT NULL CHECK (json_valid(entry))
) STRICT;
CREATE INDEX IF NOT EXISTS watch_conversation ON watch(conversation_id);

/* An automation's fire in flight. Owned by the automation, not the conversation: the fire is journalled before the
   conversation it opens exists, so nothing references a conversation row here. */
CREATE TABLE IF NOT EXISTS fire_journal (
    automation_id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL,
    payload TEXT,
    origin TEXT CHECK (origin IS NULL OR json_valid(origin)),
    title TEXT
) STRICT;
`;

// Every schema change after the baseline, in order; the database's `user_version` says how many it has taken.
export const CONVERSATIONS_STEPS: readonly SqliteStep[] = [
    {
        // The run a turn in flight is, and while it is parked on a person the rows it drew (turn-journal.ts).
        describe: "adds turn_journal.run",
        up: (db) => db.exec("ALTER TABLE turn_journal ADD COLUMN run TEXT CHECK (run IS NULL OR json_valid(run))"),
    },
    {
        // The sender's lane, thread and provider session of a fire in flight, so a restart's re-fire wears the role its
        // sender was given and continues the thread it belonged to (turn-journal.ts). Null on every row written before.
        describe: "adds fire_journal.lane, fire_journal.thread and fire_journal.session_id",
        up: (db) =>
            db.exec(`
                ALTER TABLE fire_journal ADD COLUMN lane TEXT CHECK (lane IS NULL OR json_valid(lane));
                ALTER TABLE fire_journal ADD COLUMN thread TEXT;
                ALTER TABLE fire_journal ADD COLUMN session_id TEXT;
            `),
    },
    {
        // The threads of a team-chat automation are worked on side by side (automations/scheduler.ts, FireLanes), so an
        // automation can have a fire in flight on each of several conversations, and a fire is filed under the
        // conversation it runs in (turn-journal.ts). Every fire in flight moves across, so one the daemon died under
        // before this step is still re-fired after it.
        // A new table rather than fire_journal rebuilt under a new key, because a build from before this step prepares
        // its upsert into fire_journal ON CONFLICT(automation_id) as it opens the database, which fails on a table with no
        // such key: a rolled-back build would not boot. fire_journal stays, emptied, so such a build still reads and
        // writes it; a fire it leaves there in flight is not one this build re-fires.
        describe: "moves the automation fires in flight from fire_journal into fire_journal_by_conversation, one per conversation",
        up: (db) =>
            db.exec(`
                CREATE TABLE fire_journal_by_conversation (
                    conversation_id TEXT PRIMARY KEY,
                    automation_id TEXT NOT NULL,
                    started_at INTEGER NOT NULL,
                    attempts INTEGER NOT NULL,
                    payload TEXT,
                    origin TEXT CHECK (origin IS NULL OR json_valid(origin)),
                    title TEXT,
                    lane TEXT CHECK (lane IS NULL OR json_valid(lane)),
                    thread TEXT,
                    session_id TEXT
                ) STRICT;
                INSERT OR REPLACE INTO fire_journal_by_conversation
                    (conversation_id, automation_id, started_at, attempts, payload, origin, title, lane, thread, session_id)
                    SELECT conversation_id, automation_id, started_at, attempts, payload, origin, title, lane, thread, session_id
                    FROM fire_journal ORDER BY started_at;
                DELETE FROM fire_journal;
            `),
    },
    {
        describe: "journals automation admissions in FIFO order before they wait for a lane",
        up: (db) => db.exec(`CREATE TABLE IF NOT EXISTS fire_admission (
            position INTEGER PRIMARY KEY AUTOINCREMENT,
            id TEXT NOT NULL UNIQUE,
            entry TEXT NOT NULL CHECK (json_valid(entry))
        ) STRICT;`),
    },
    {
        // Where a landing's files are counted from (agents-store.ts RepoRecord). Null on every row written before, which
        // counts the whole branch, as an older build does.
        describe: "adds conversation_repo.landed_from",
        up: (db) => db.exec("ALTER TABLE conversation_repo ADD COLUMN landed_from TEXT"),
    },
];

// The upgrade runs in the boot step (store/evolution/state-convergence.ts), under its journal, with the database and its sidecars
// copied aside first, so a rolled-back build gets back the file it knew. Opening the database below takes any step
// this missed (a guest, a failed boot step), as every SQLite program does.
export const conversationsSchemaStep = defineStep({
    id: "conversations-db-schema",
    describe: "upgrades the conversations database schema",
    plan: async ({ roots }) => {
        const path = conversationsDbPath(roots.history);
        const from = await headerSchemaVersion(path);
        const to = targetVersion(CONVERSATIONS_STEPS);
        if (from === undefined || Math.max(from, 1) >= to) {
            return undefined;
        }
        return {
            changes: CONVERSATIONS_STEPS.slice(Math.max(from, 1) - 1).map((step) => step.describe),
            writes: new Map(),
            touches: [path, `${path}-wal`, `${path}-shm`],
            effect: () => {
                const db = openSqlite(path);
                try {
                    migrateSqlite(db, SCHEMA, CONVERSATIONS_STEPS);
                } finally {
                    db.close();
                }
                return Promise.resolve();
            },
        };
    },
});

export interface ConversationsDb {
    // The file it was opened from (`:memory:` for a test's), which names it where its rows are reported.
    readonly path: string;
    readonly db: DatabaseSync;
    // All of `work` or none of it, over this database (sqlite.ts).
    readonly transaction: <T>(work: () => T) => T;
    // Resolves once everything written before the call is on disk, and rejects where the disk refuses it. Waited for by
    // whoever promises something outside this process on the strength of a row: a provider call that must not run twice,
    // an answer to a person, a source let go of because the row now holds its work. On its file every write was on disk
    // as it returned, so there it resolves at once.
    readonly flushed: () => Promise<void>;
    // Runs `work` and answers once what it wrote is on disk, at once when it wrote nothing; where the disk refuses, the
    // answer stands. For a request, whose answer is a promise to somebody outside (http/answers-on-disk.ts).
    readonly flushedAfter: <T>(work: () => Promise<T>) => Promise<T>;
    // A consistent copy of the whole database at `path` while writers carry on, which a file copy of a WAL database is
    // not; what an export packs.
    readonly snapshot: (path: string) => Promise<void>;
    // Whether no table holds a row: a volume nothing has happened on yet, whose database an export need not carry.
    readonly empty: () => boolean;
    // Every row of the database at `path` into this one, replacing a conversation that has the same id with the whole of
    // what arrived for it; what an arrival lands. The arrived copy is brought to this build's schema first and copied
    // by column name, so a bundle from another version lands whatever its columns' order. `landed` hears the ids of the
    // conversations that arrived in the same breath as their rows are in, and the answer comes once they are on disk.
    readonly adopt: (path: string, landed?: (ids: readonly string[]) => void) => Promise<readonly string[]>;
    // Every row naming the conversation in any table, by table, found by reading the schema rather than knowing it: the
    // `conversation` row by its id, every other by its `conversation_id`. What a person diagnosing one reads.
    readonly rowsOf: (conversationId: string) => Record<string, Record<string, unknown>[]>;
}

// A stored JSON column read back as the value it holds; every other column as stored.
const readable = (row: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
        Object.entries(row).map(([column, value]) => [column, typeof value === "string" && /^[[{]/.test(value) ? JSON.parse(value) : value]),
    );

// What an arriving row replaces, by the column that names it: the cascade from its conversation takes the rest.
const REPLACED_BY = [
    ["conversation", "id"],
    ["fire_journal", "automation_id"],
    ["fire_journal_by_conversation", "conversation_id"],
    ["fire_admission", "id"],
] as const;

export const columnsOf = (db: DatabaseSync, table: string): readonly string[] =>
    (db.prepare("SELECT name FROM pragma_table_info(?)").all(table) as { name: string }[]).map(({ name }) => name);

// Every row of `arrived` into `db`, over the columns both builds' schemas have. Answers the conversations that arrived.
const landRows = (db: DatabaseSync, arrived: DatabaseSync): readonly string[] => {
    for (const [table, key] of REPLACED_BY) {
        const replace = db.prepare(`DELETE FROM ${table} WHERE ${key} = ?`);
        for (const row of arrived.prepare(`SELECT ${key} FROM ${table}`).all()) {
            replace.run(row[key] ?? null);
        }
    }
    for (const table of CONVERSATION_TABLES) {
        const there = new Set(columnsOf(arrived, table));
        // A queue's positions are each database's own count: what arrives queues behind what waits here.
        const shared = columnsOf(db, table).filter((name) => there.has(name) && (table !== "fire_admission" || name !== "position"));
        const names = shared.map((name) => `"${name}"`).join(", ");
        const insert = db.prepare(`INSERT INTO ${table} (${names}) VALUES (${shared.map(() => "?").join(", ")})`);
        for (const row of arrived.prepare(`SELECT ${names} FROM ${table} ORDER BY rowid`).all()) {
            insert.run(...shared.map((name) => row[name] ?? null));
        }
    }
    return (arrived.prepare("SELECT id FROM conversation ORDER BY id").all() as { id: string }[]).map(({ id }) => id);
};

// An arrival is a copy the bundle unpacked for this, so it may be upgraded in place before it is read. Opened in its own
// journal mode, not the WAL a live database runs in, so the copy stays one standalone file.
const openArrival = async (source: string, kept: MemoryDatabase | undefined): Promise<DatabaseSync> => {
    const arrived = new DatabaseSync(kept === undefined ? source : IN_MEMORY);
    try {
        if (kept !== undefined) {
            loadImage(arrived, await kept.imageOf(source));
        }
        migrateSqlite(arrived, SCHEMA, CONVERSATIONS_STEPS);
        return arrived;
    } catch (error) {
        arrived.close();
        throw error;
    }
};

export const openConversationsDb = (path: string): ConversationsDb => conversationsDbOver(openSqlite(path), path);

// What SQLite's own quick check finds wrong with an open database, its first few findings on one line (without the
// banner naming the schema, which is always `main` here); undefined when sound.
export const damageIn = (db: DatabaseSync): string | undefined => {
    const findings = (db.prepare("PRAGMA quick_check").all() as Record<string, unknown>[])
        .flatMap((row) => String(Object.values(row)[0]).split("\n"))
        .map((line) => line.trim())
        .filter((line) => line !== "" && !line.startsWith("***"));
    if (findings.length === 1 && findings[0] === "ok") {
        return undefined;
    }
    return findings.length === 0 ? "the check did not say what" : findings.slice(0, 3).join("; ");
};

// Thrown when a file SQLite's own check calls sound could not be brought to this build's schema: a step that throws, a
// volume that refused the upgrade's write, another process holding the lock. None of that is the file's fault, so
// nothing may set it aside as damaged (conversations-db-recovery.ts lets this through and the boot fails).
export class ConversationsUpgradeError extends Error {
    constructor(cause: unknown) {
        super(`the conversation database is sound, but this build could not bring it to its schema (${errorMessage(cause)}); it was left as it is`, { cause });
        this.name = "ConversationsUpgradeError";
    }
}

// Thrown for a file that is itself broken, as its bytes or SQLite's own check say: the one failure it may be set aside for.
export class ConversationsDamagedError extends Error {
    constructor(reason: string, cause?: unknown) {
        super(reason, { cause });
        this.name = "ConversationsDamagedError";
    }
}

const asDamage = (error: unknown): unknown => (isSqliteDamage(error) ? new ConversationsDamagedError(errorMessage(error), error) : error);

// Why an open database could not be brought to this build's schema: the file, if the check finds it broken, else the
// upgrade. A check that could not be made for the disk's sake says neither, and its own error stands.
const upgradeFailure = (db: DatabaseSync, error: unknown): unknown => {
    try {
        return damageIn(db) === undefined ? new ConversationsUpgradeError(error) : new ConversationsDamagedError(errorMessage(error), error);
    } catch (unchecked) {
        return asDamage(unchecked);
    }
};

const throwDamage = (db: DatabaseSync, check: boolean): void => {
    const damage = check ? damageIn(db) : undefined;
    if (damage !== undefined) {
        throw new ConversationsDamagedError(`the integrity check found damage: ${damage}`);
    }
};

// Reads the file without a write, the quick check over it when `check` asks, and throws for one that is broken: the last
// connection that may write folds the log into the file as it closes and deletes it, and what is set aside is to be as it
// was found. Answers whether it could be read, which a disk with no room for the log's index does not allow.
const looked = (path: string, check: boolean): boolean => {
    let db: DatabaseSync | undefined;
    try {
        db = openSqlite(path, { readOnly: true });
        db.prepare("SELECT count(*) FROM sqlite_schema").get();
        throwDamage(db, check);
        return true;
    } catch (error) {
        const told = asDamage(error);
        if (told instanceof ConversationsDamagedError) {
            throw told;
        }
        return false;
    } finally {
        db?.close();
    }
};

// Opens the file, runs the quick check over it first when `check` asks, and brings it to this build's schema; throws
// when any of that fails, having closed what it opened. ConversationsDamagedError is the file's fault, and the caller
// sets it aside (conversations-db-recovery.ts); ConversationsUpgradeError is this build's, over a file the check calls
// sound. Anything else is the disk's or a lock's, and says nothing against the file.
export const openCheckedConversationsDb = (path: string, check: boolean): ConversationsDb => {
    const read = looked(path, check);
    let db: DatabaseSync | undefined;
    try {
        db = openSqlite(path);
        throwDamage(db, check && !read);
    } catch (error) {
        db?.close();
        throw asDamage(error);
    }
    try {
        return conversationsDbOver(db, path);
    } catch (error) {
        const failure = upgradeFailure(db, error);
        db.close();
        throw failure;
    }
};

/**
 * An opened database held in memory from here on, its file written by a thread of its own (memory/memory-database.ts).
 * Where that cannot start, the database as it was opened, on its file and on the main loop.
 */
export const conversationsInMemory = (opened: ConversationsDb, options: MemoryDatabaseOptions): ConversationsDb => {
    let kept: MemoryDatabase;
    try {
        kept = memoryDatabase(opened.db, opened.path, options);
    } catch (error) {
        options.logger.error({ err: error, path: opened.path }, "conversations: the database could not be held in memory, so the main loop reads and writes its file, as before");
        return opened;
    }
    return conversationsDbOver(kept.db, opened.path, kept);
};

// The database behind an open handle, brought to this build's schema first. `kept`: what puts it on disk when it is held
// in memory; absent, the handle is on the file itself.
const conversationsDbOver = (db: DatabaseSync, path: string, kept?: MemoryDatabase): ConversationsDb => {
    migrateSqlite(db, SCHEMA, CONVERSATIONS_STEPS);
    const tx = <T>(work: () => T): T => immediateTransaction(db, work);
    const flushed = async (): Promise<void> => await kept?.flushed();
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
    // The column that names a conversation in each table, where one does.
    const keyOf = (table: string): string | undefined =>
        table === "conversation" ? "id" : columnsOf(db, table).includes("conversation_id") ? "conversation_id" : undefined;
    return {
        path,
        db,
        transaction: tx,
        flushed,
        flushedAfter: async (work) => await (kept === undefined ? work() : kept.flushedAfter(work)),
        snapshot: async (target) => {
            if (kept === undefined) {
                db.prepare("VACUUM INTO ?").run(target);
                return;
            }
            await kept.copyTo(target);
        },
        empty: () => (tables.all() as { name: string }[]).every(({ name }) => db.prepare(`SELECT 1 FROM "${name}" LIMIT 1`).get() === undefined),
        adopt: async (source, landed) => {
            const arrived = await openArrival(source, kept);
            let ids: readonly string[];
            try {
                ids = tx(() => landRows(db, arrived));
            } finally {
                arrived.close();
            }
            landed?.(ids);
            await flushed();
            return ids;
        },
        rowsOf: (conversationId) =>
            Object.fromEntries(
                (tables.all() as { name: string }[]).flatMap(({ name }) => {
                    const key = keyOf(name);
                    const rows = key === undefined ? [] : (db.prepare(`SELECT * FROM "${name}" WHERE "${key}" = ?`).all(conversationId) as Record<string, unknown>[]);
                    return rows.length === 0 ? [] : [[name, rows.map(readable)]];
                }),
            ),
    };
};
