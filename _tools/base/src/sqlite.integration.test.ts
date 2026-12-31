import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { IN_MEMORY, immediateTransaction, isSqliteDamage, isSqliteRefusal, openSqlite } from "./sqlite.js";

const dirs: string[] = [];
const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "base-sqlite-"));
    dirs.push(dir);
    return dir;
};
const openTable = (): DatabaseSync => {
    const db = openSqlite(IN_MEMORY);
    db.exec("CREATE TABLE t (n INTEGER);");
    return db;
};

afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

// A pragma's one column, whatever SQLite names it (`busy_timeout` answers as `timeout`).
const pragma = (db: DatabaseSync, name: string): unknown => Object.values(db.prepare(`PRAGMA ${name}`).get() ?? {})[0];

test("openSqlite opens a file database in WAL with foreign keys and a busy timeout, creating its directory", () => {
    const path = join(tempDir(), "nested", "state.db");
    const db = openSqlite(path);
    const settings = ["journal_mode", "synchronous", "foreign_keys", "busy_timeout"].map((name) => pragma(db, name));
    expect(settings).toEqual(["wal", 1, 1, 5000]);
    db.close();
});

// Left at its full length, each commit over its old frames read them back from the disk first (2026-12-26).
test("a log SQLite starts over is cut to what it holds", () => {
    const path = join(tempDir(), "state.db");
    const db = openSqlite(path);
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT)");
    const put = db.prepare("INSERT OR REPLACE INTO t VALUES (?, ?)");
    const log = (): number => statSync(`${path}-wal`).size;
    let longest = 0;
    // SQLite checkpoints a log past 1,000 pages and starts it over at the next commit.
    for (let n = 0; n < 2000 && log() >= longest; n += 1) {
        longest = log();
        put.run(n % 300, "x".repeat(3000));
    }
    expect(longest).toBeGreaterThan(1000 * 4096);
    expect(log()).toBeLessThan(longest / 10);
    db.close();
});

test("openSqlite keeps an in-memory database out of WAL, and a read-only open creates nothing", () => {
    const memory = openSqlite(IN_MEMORY);
    expect([pragma(memory, "journal_mode"), pragma(memory, "foreign_keys")]).toEqual(["memory", 1]);
    memory.close();
    const missing = join(tempDir(), "absent", "state.db");
    expect(() => openSqlite(missing, { readOnly: true })).toThrow();
    expect(existsSync(join(missing, ".."))).toBe(false);
});

// A link to nowhere in its place is a log's index the disk will not make, as a full one will not.
test("a database whose log's index the disk refuses still opens, reads and writes, by one connection alone", () => {
    const path = join(tempDir(), "state.db");
    const before = openSqlite(path);
    before.exec("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1)");
    before.close();
    symlinkSync(join(dirname(path), "no", "such", "place"), `${path}-shm`);

    const db = openSqlite(path);
    db.exec("INSERT INTO t VALUES (2)");
    expect([pragma(db, "journal_mode"), db.prepare("SELECT n FROM t").all()]).toEqual(["wal", [{ n: 1 }, { n: 2 }]]);
    db.close();

    // The next one has the ordinary way back.
    rmSync(`${path}-shm`);
    const after = openSqlite(path);
    expect([pragma(after, "locking_mode"), after.prepare("SELECT count(*) AS n FROM t").get()]).toEqual(["normal", { n: 2 }]);
    after.close();
});

test("only what SQLite says of the file is damage: a disk that refuses and a lock held elsewhere are not", () => {
    const thrownBy = (work: () => unknown): unknown => {
        try {
            return work();
        } catch (error) {
            return error;
        }
    };
    const dir = tempDir();
    const garbage = join(dir, "garbage.db");
    writeFileSync(garbage, "bytes that are no database, and long enough for SQLite to read a header from them ".repeat(3));
    const folder = join(dir, "folder.db");
    mkdirSync(folder);
    const locked = join(dir, "locked.db");
    const holder = openSqlite(locked);
    const other = openSqlite(locked);
    other.exec("PRAGMA busy_timeout = 0");
    holder.exec("BEGIN IMMEDIATE");
    const said = [thrownBy(() => openSqlite(garbage)), thrownBy(() => openSqlite(folder)), thrownBy(() => other.exec("BEGIN IMMEDIATE"))];
    expect(said.map((error) => [isSqliteDamage(error), isSqliteRefusal(error)])).toEqual([
        [true, false],
        [false, true],
        [false, false],
    ]);
    holder.close();
    other.close();
});

test("immediateTransaction commits its work together, and a throw rolls every statement back", () => {
    const db = openTable();
    expect(immediateTransaction(db, () => db.prepare("INSERT INTO t (n) VALUES (?)").run(1).changes)).toBe(1);
    expect(() =>
        immediateTransaction(db, () => {
            db.prepare("INSERT INTO t (n) VALUES (?)").run(2);
            throw new Error("nope");
        }),
    ).toThrow("nope");
    expect(db.prepare("SELECT n FROM t").all()).toEqual([{ n: 1 }]);
    expect(db.isTransaction).toBe(false);
    db.close();
});

test("an immediateTransaction inside another joins it, so the outer rollback takes the inner work too", () => {
    const db = openTable();
    expect(() =>
        immediateTransaction(db, () => {
            immediateTransaction(db, () => db.prepare("INSERT INTO t (n) VALUES (?)").run(1));
            throw new Error("outer failed");
        }),
    ).toThrow("outer failed");
    expect(db.prepare("SELECT n FROM t").all()).toEqual([]);
    db.close();
});

test("immediateTransaction refuses asynchronous work and rolls back what it began", () => {
    const db = openTable();
    expect(() => immediateTransaction(db, async () => undefined)).toThrow("a transaction's work must be synchronous");
    expect(db.isTransaction).toBe(false);
    db.close();
});

test("immediateTransaction holds the write lock from BEGIN, before its first write", () => {
    const path = join(tempDir(), "locked.db");
    const db = openSqlite(path);
    db.exec("CREATE TABLE t (n INTEGER)");
    const other = new DatabaseSync(path);
    other.exec("PRAGMA busy_timeout = 0");
    immediateTransaction(db, () => {
        expect(() => other.exec("BEGIN IMMEDIATE")).toThrow("database is locked");
    });
    other.exec("BEGIN IMMEDIATE");
    other.exec("ROLLBACK");
    other.close();
    db.close();
});
