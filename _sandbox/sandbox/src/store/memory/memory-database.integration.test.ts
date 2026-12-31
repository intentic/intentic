import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { openSqlite } from "@intentic/base/sqlite";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { CONVERSATIONS_STEPS, conversationsDbPath, openConversationsDb } from "../conversations-db.js";
import { openConversationsDbAtBoot } from "../conversations-db-recovery.js";
import { sqliteTurnJournal } from "../journals/turn-journal.js";
import { memoryDatabase } from "./memory-database.js";
import { heard, heldInMemory, writeOne } from "./memory-database.testing.js";

const PROGRAM = join(import.meta.dirname, "memory-database.testing.ts");

const roots: string[] = [];
const root = (): string => {
    const made = mkdtempSync(join(tmpdir(), "memory-database-"));
    roots.push(made);
    return made;
};
afterEach(async () => {
    await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// Every row of every table, by table, in an order of its own making: what two copies must agree on.
const rowsIn = (db: DatabaseSync): Record<string, string[]> => {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    return Object.fromEntries(
        tables.map(({ name }) => [
            String(name),
            db
                .prepare(`SELECT * FROM "${String(name)}"`)
                .all()
                .map((row) => JSON.stringify(row))
                .toSorted(),
        ]),
    );
};
const onDisk = (path: string): Record<string, string[]> => {
    const db = new DatabaseSync(path);
    try {
        expect(db.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
        return rowsIn(db);
    } finally {
        db.close();
    }
};
const idsOnDisk = (path: string): string[] => (onDisk(path)["conversation"] ?? []).map((row) => (JSON.parse(row) as { id: string }).id);

// A small generator of its own, so a failing seed runs again the same.
const seeded = (seed: number): ((below: number) => number) => {
    let state = seed;
    return (below) => {
        state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
        return (state >>> 8) % below;
    };
};

test("every table of the conversation database has the primary key its changes are recorded by", async () => {
    const lines = heard();
    const db = heldInMemory(conversationsDbPath(root()), { logger: lines.logger });
    // Held on its file instead, it would have said so in one line.
    expect(lines.lines).toEqual([]);
    expect(db.db.prepare("PRAGMA database_list").all()).toMatchObject([{ name: "main", file: "" }]);
});

test("a table no change would be recorded for keeps the database on its file, and says so", () => {
    const path = conversationsDbPath(root());
    openConversationsDb(path).db.exec("CREATE TABLE unkeyed (words TEXT) STRICT");
    const lines = heard();
    const db = heldInMemory(path, { logger: lines.logger });
    writeOne(db, 1);
    expect(idsOnDisk(path)).toEqual(["c1"]);
    expect(lines.lines).toEqual(["error: conversations: the database could not be held in memory, so the main loop reads and writes its file, as before"]);
});

describe("the file is what memory is", () => {
    test.each([1, 2, 3, 4, 5, 6])("after any work, cascades, failed transactions and lone statements included (seed %i)", async (seed) => {
        const path = conversationsDbPath(root());
        const lines = heard();
        const kept = heldInMemory(path, { logger: lines.logger });
        const { db, transaction } = kept;
        const pick = seeded(seed);
        const conversation = (): string => `c${pick(12)}`;
        const work: (() => void)[] = [
            () => void db.prepare("INSERT INTO conversation(id, record) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record = excluded.record").run(conversation(), JSON.stringify({ at: pick(1_000), filler: "y".repeat(pick(3_000)) })),
            () => void db.prepare("INSERT OR REPLACE INTO checkpoint(conversation_id, message, anchor) SELECT id, ?, '{}' FROM conversation WHERE id = ?").run(pick(4), conversation()),
            () => void db.prepare("INSERT OR IGNORE INTO conversation_repo(conversation_id, position, repo, base) SELECT id, ?, ?, 'b' FROM conversation WHERE id = ?").run(pick(3), `r${pick(3)}`, conversation()),
            // A key that moves is a row gone and another come, and two that change places pass through one another.
            () => void db.prepare("UPDATE OR IGNORE conversation_repo SET repo = CASE repo WHEN 'r0' THEN 'r1' ELSE 'r0' END WHERE conversation_id = ?").run(conversation()),
            () => void db.prepare("INSERT OR REPLACE INTO turn_journal(conversation_id, started_at, attempts, turn) SELECT id, ?, 0, '{}' FROM conversation WHERE id = ?").run(pick(1_000), conversation()),
            () => void db.prepare("INSERT OR REPLACE INTO watch(id, conversation_id, entry) SELECT ?, id, '{}' FROM conversation WHERE id = ?").run(`w${pick(6)}`, conversation()),
            () => void db.prepare("INSERT INTO fire_admission(id, entry) VALUES (?, '{}') ON CONFLICT(id) DO UPDATE SET entry = excluded.entry").run(`f${pick(6)}`),
            () => void db.prepare("DELETE FROM fire_admission WHERE id = ?").run(`f${pick(6)}`),
            // Everything hanging from the conversation goes with it.
            () => void db.prepare("DELETE FROM conversation WHERE id = ?").run(conversation()),
            () => void db.exec("UPDATE checkpoint SET anchor = '{\"n\":1}' WHERE message = 2"),
        ];
        const some = (): void => {
            for (let n = pick(5); n >= 0; n -= 1) {
                work[pick(work.length)]?.();
            }
        };
        for (let round = 0; round < 300; round += 1) {
            const kind = pick(10);
            if (kind < 5) {
                transaction(some);
            } else if (kind < 7) {
                some();
            } else {
                expect(() =>
                    transaction(() => {
                        some();
                        throw new Error("changed its mind");
                    }),
                ).toThrow("changed its mind");
            }
            // Handed over one by one, several together, and all that a busy disk left waiting.
            if (pick(3) === 0) {
                await (pick(8) === 0 ? kept.flushed() : Promise.resolve());
            }
        }
        await kept.flushed();
        const memory = rowsIn(db);
        expect(memory["conversation"]?.length).toBeGreaterThan(0);
        expect(onDisk(path)).toEqual(memory);
        // Every change fitted the row it was made on: nothing had to be put right by writing the file whole.
        expect(lines.lines).toEqual([]);
        // What the next start reads is that same thing, a queue's count included.
        await sqliteTurnJournal(kept).recordFire({ kind: "automation", id: "last", automationId: "a", conversationId: "c", startedAt: 1, attempts: 0 });
        expect((await sqliteTurnJournal(openConversationsDb(path)).list()).filter((entry) => "id" in entry)).toEqual(
            (await sqliteTurnJournal(kept).list()).filter((entry) => "id" in entry),
        );
    });
});

describe("a process that ends", () => {
    test.each([40, 200, 900])("killed -9 after %i acknowledged writes: every one of them is in the file, whole", async (writes) => {
        const path = conversationsDbPath(root());
        const child = spawn(process.execPath, ["--conditions=@intentic/src", PROGRAM, path], { stdio: ["ignore", "pipe", "inherit"] });
        let said = "";
        child.stdout.setEncoding("utf8").on("data", (text: string) => {
            said += text;
            if (said.split("\n").length > writes) {
                child.kill("SIGKILL");
            }
        });
        await once(child, "close");
        // The last line may have been cut as it was said.
        const acknowledged = said.split("\n").slice(0, -1).map((n) => `c${n}`);
        expect(acknowledged.length).toBeGreaterThanOrEqual(writes);
        const kept = onDisk(path);
        const there = new Set((kept["conversation"] ?? []).map((row) => (JSON.parse(row) as { id: string }).id));
        expect(acknowledged.filter((id) => !there.has(id))).toEqual([]);
        // Each transaction is there with all its rows, and none after one that is missing.
        expect([kept["conversation_repo"]?.length, kept["turn_journal"]?.length]).toEqual([there.size, there.size]);
        expect([...Array(there.size).keys()].filter((n) => !there.has(`c${n}`))).toEqual([]);
    });

    test("that chose to end wrote its last changes on its way out", async () => {
        const path = conversationsDbPath(root());
        const child = spawn(process.execPath, ["--conditions=@intentic/src", PROGRAM, path, "50"], { stdio: ["ignore", "ignore", "inherit"] });
        expect(await once(child, "close")).toEqual([0, null]);
        expect(idsOnDisk(path)).toHaveLength(50);
    });
});

// A store thread that fails as it is told to, beside the real one: a module made for the test, on the real file's code.
const failingThread = (dir: string, body: string): URL => {
    const at = join(dir, "failing-worker.ts");
    writeFileSync(
        at,
        `import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { keptFile } from ${JSON.stringify(join(import.meta.dirname, "kept-file.ts"))};
const starts = ${JSON.stringify(join(dir, "starts"))};
appendFileSync(starts, "s");
const life = readFileSync(starts, "utf8").length;
const file = keptFile(workerData.path);
const put = (ask) => (ask.do === "write" ? file.write(ask.changes) : file.level(ask.image, ask.aside));
let asked = 0;
${body}`,
    );
    return pathToFileURL(at);
};
const startsIn = (dir: string): number => readFileSync(join(dir, "starts"), "utf8").length;

describe("the store thread", () => {
    test("that dies, before or after it wrote what it was given, is started again and nothing is lost", async () => {
        const dir = root();
        const path = conversationsDbPath(dir);
        const lines = heard();
        const module = failingThread(
            dir,
            `parentPort.on("message", (ask) => {
    asked += 1;
    // Each life but the last ends on its third ask: the first before writing it, the second after.
    if (life < 3 && asked === 3) {
        if (life === 2) put(ask);
        process.exit(1);
    }
    parentPort.postMessage({ id: ask.id, ok: true, value: put(ask) });
});`,
        );
        const kept = heldInMemory(path, { logger: lines.logger, module });
        for (let n = 0; n < 20; n += 1) {
            writeOne(kept, n);
            kept.db.prepare("DELETE FROM conversation WHERE id = ?").run(`c${n - 3}`);
            await kept.flushed();
            expect(onDisk(path)).toEqual(rowsIn(kept.db));
        }
        expect(startsIn(dir)).toBe(3);
        expect(lines.lines).toEqual(Array(2).fill("warn: store: the thread that writes the database ended; it is started again and the file written whole"));
    });

    test("that cannot be kept running leaves the main loop to write, said once", async () => {
        const dir = root();
        const path = conversationsDbPath(dir);
        const lines = heard();
        const kept = heldInMemory(path, { logger: lines.logger, module: failingThread(dir, "process.exit(1);") });
        for (let n = 0; n < 5; n += 1) {
            writeOne(kept, n);
            await kept.flushed();
        }
        expect(onDisk(path)).toEqual(rowsIn(kept.db));
        expect(lines.lines.filter((line) => line.startsWith("error"))).toEqual([
            "error: store: the thread that writes the database cannot be kept running, so the main loop writes it, as before there was one",
        ]);
        // Copies and arrivals too.
        await kept.snapshot(join(dir, "copy.db"));
        expect(onDisk(join(dir, "copy.db"))).toEqual(rowsIn(kept.db));
    });

    test("that is behind makes nobody wait who did not ask to", async () => {
        const dir = root();
        const path = conversationsDbPath(dir);
        const [go, asks] = [join(dir, "go"), join(dir, "asks")];
        const module = failingThread(
            dir,
            `parentPort.on("message", (ask) => {
    appendFileSync(${JSON.stringify(asks)}, "a");
    while (!existsSync(${JSON.stringify(go)})) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    parentPort.postMessage({ id: ask.id, ok: true, value: put(ask) });
});`,
        );
        const kept = heldInMemory(path, { module });
        for (let n = 0; n <= 200; n += 1) {
            writeOne(kept, n);
            await Promise.resolve();
        }
        // Work that wrote nothing is answered, with all of others' still owed.
        expect(await kept.flushedAfter(async () => "read")).toBe("read");
        expect(idsOnDisk(path)).toEqual([]);
        const answered = kept.flushedAfter(async () => writeOne(kept, 201));
        writeFileSync(go, "");
        // And work that wrote waits for its own, all that gathered behind the slow write going as one.
        await answered;
        expect(idsOnDisk(path)).toHaveLength(202);
        expect(readFileSync(asks, "utf8")).toBe("aa");
    });
});

// The disk the file is on, small enough to fill: a mount of the child's own, gone with it.
const ownMount = requires(
    process.platform === "linux" && spawnSync("unshare", ["--mount", "--propagation", "private", "true"], { timeout: 10_000 }).status === 0,
    "CAP_SYS_ADMIN (unshare --mount)",
    { lane: "machine" },
);

describe("a disk that refuses", () => {
    test.skipIf(!ownMount.runs)(
        ownMount.title("a full disk: the write is refused to whoever waits for it, kept in memory, and written once there is room"),
        async () => {
            const dir = join(root(), "small");
            mkdirSync(dir);
            const script = `
                import { rmSync, writeFileSync } from "node:fs";
                import { heard, heldInMemory, writeOne } from ${JSON.stringify(PROGRAM)};
                const path = ${JSON.stringify(join(dir, "conversations.db"))};
                const lines = heard();
                const kept = heldInMemory(path, { logger: lines.logger });
                writeOne(kept, 0);
                await kept.flushed();
                writeFileSync(${JSON.stringify(join(dir, "filler"))}, Buffer.alloc(3 * 1024 * 1024 - 300_000));
                let refused = [];
                for (let n = 1; n <= 40; n += 1) {
                    writeOne(kept, n, 20_000);
                    await kept.flushed().catch((error) => refused.push(error.message));
                }
                // An answer that leans on it stands, and the rows are here to read.
                await kept.flushedAfter(async () => writeOne(kept, 41));
                const held = kept.db.prepare("SELECT count(*) AS n FROM conversation").get().n;
                rmSync(${JSON.stringify(join(dir, "filler"))});
                await kept.flushed();
                const { DatabaseSync } = await import("node:sqlite");
                const file = new DatabaseSync(path);
                const written = file.prepare("SELECT count(*) AS n FROM conversation").get().n;
                const sound = file.prepare("PRAGMA integrity_check").get().integrity_check;
                console.log(JSON.stringify({ refused: [...new Set(refused)], held, written, sound, lines: lines.lines }));
                process.exit(0);
            `;
            const run = spawnSync(
                "unshare",
                ["--mount", "--propagation", "private", "sh", "-c", `mount -t tmpfs -o size=3m tmpfs "$1" && exec "$2" --conditions=@intentic/src -e "$3"`, "sh", dir, process.execPath, script],
                { encoding: "utf8", timeout: 60_000, cwd: import.meta.dirname },
            );
            expect(run.stderr).toBe("");
            expect(JSON.parse(run.stdout)).toEqual({
                refused: ["database or disk is full"],
                held: 42,
                written: 42,
                sound: "ok",
                lines: [
                    "error: store: the disk refused a write; it is kept in memory and tried again until it is taken",
                    "info: store: the disk takes writes again, and nothing was lost",
                ],
            });
        },
    );

    test("a write nobody waits for is tried again by itself", async () => {
        const dir = root();
        const path = conversationsDbPath(dir);
        const module = failingThread(
            dir,
            `parentPort.on("message", (ask) => {
    asked += 1;
    parentPort.postMessage({ id: ask.id, ok: true, value: asked < 3 ? { ok: false, reason: "disk I/O error", damaged: false } : put(ask) });
});`,
        );
        const kept = heldInMemory(path, { module });
        writeOne(kept, 1);
        await waitFor(() => expect(idsOnDisk(path)).toEqual(["c1"]), { timeout: 10_000 });
    });
});

// Writes over the middle of the file, its first page left alone, as a failing disk would. The write before it has whoever
// holds the file open read it again.
const damage = (path: string): void => {
    const db = openSqlite(path);
    db.exec(`PRAGMA user_version = ${Number(db.prepare("PRAGMA user_version").get()?.["user_version"])}; PRAGMA wal_checkpoint(TRUNCATE)`);
    db.close();
    const file = openSync(path, "r+");
    writeSync(file, Buffer.alloc(30 * 4096, 0xff), 0, 30 * 4096, 4096);
    closeSync(file);
};

describe("a damaged file", () => {
    test("found while running is set aside and made again from memory, and the owner is told", async () => {
        const path = conversationsDbPath(root());
        const told: string[] = [];
        const lines = heard();
        const kept = heldInMemory(path, { logger: lines.logger, damaged: (aside) => told.push(aside) });
        for (let n = 0; n < 60; n += 1) {
            writeOne(kept, n, 3_000);
        }
        await kept.flushed();
        damage(path);
        for (let n = 60; n < 90; n += 1) {
            writeOne(kept, n);
            kept.db.prepare("UPDATE conversation SET record = '{}' WHERE id = ?").run(`c${n - 60}`);
            await kept.flushed();
        }
        expect(onDisk(path)).toEqual(rowsIn(kept.db));
        expect(told).toHaveLength(1);
        expect(readdirSync(join(path, "..")).filter((name) => name.includes(".corrupt-"))).toHaveLength(1);
        expect(lines.lines).toEqual(["error: store: the database file is damaged; it is set aside and made again from memory"]);
    });

    test("found at the start is set aside and salvaged before anything of it is held in memory", async () => {
        const historyRoot = root();
        const path = conversationsDbPath(historyRoot);
        const before = openConversationsDb(path);
        for (let n = 0; n < 60; n += 1) {
            writeOne(before, n, 3_000);
        }
        before.db.close();
        damage(path);
        const lines = heard();
        const opened = openConversationsDbAtBoot({ historyRoot, check: true, logger: lines.logger });
        expect(opened.recovery).toMatchObject({ kind: "replaced" });
        const kept = heldInMemory(path);
        writeOne(kept, 1_000);
        await kept.flushed();
        expect(onDisk(path)).toEqual(rowsIn(kept.db));
    });

    test("a file somebody else changed is written whole from memory", async () => {
        const path = conversationsDbPath(root());
        const lines = heard();
        const kept = heldInMemory(path, { logger: lines.logger });
        writeOne(kept, 1);
        writeOne(kept, 2);
        await kept.flushed();
        const other = openSqlite(path);
        other.exec("UPDATE conversation SET record = '{\"by\":\"somebody else\"}' WHERE id = 'c1'; DELETE FROM conversation WHERE id = 'c2'");
        other.close();
        kept.db.exec("UPDATE conversation SET record = '{\"by\":\"us\"}'");
        await kept.flushed();
        expect(onDisk(path)).toEqual(rowsIn(kept.db));
        expect(lines.lines).toEqual(["warn: store: the database file was not as this daemon left it; it is written whole from memory"]);
    });
});

test("a database a released build left is brought to this schema, then held in memory, with every row", async () => {
    const path = conversationsDbPath(root());
    // The first released schema: version 1 of this file, before any step.
    const released = openConversationsDb(path);
    released.db.exec("DROP TABLE fire_journal_by_conversation; DROP TABLE fire_admission");
    for (const [table, column] of [["conversation_repo", "landed_from"], ["fire_journal", "lane"], ["fire_journal", "thread"], ["fire_journal", "session_id"], ["turn_journal", "run"]] as const) {
        released.db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    }
    released.db.exec("PRAGMA user_version = 1");
    writeOne(released, 1);
    released.db.prepare("INSERT INTO fire_journal(automation_id, conversation_id, started_at, attempts, payload) VALUES ('team', 'a-team', 5, 1, 'hi')").run();
    released.db.close();

    const kept = heldInMemory(path);
    expect(await sqliteTurnJournal(kept).list()).toMatchObject([{ kind: "automation", automationId: "team", attempts: 1, payload: "hi" }]);
    writeOne(kept, 2);
    await sqliteTurnJournal(kept).clearFire("a-team");
    expect(onDisk(path)).toEqual(rowsIn(kept.db));
    expect(idsOnDisk(path)).toEqual(["c1", "c2"]);
    const version = openSqlite(path).prepare("PRAGMA user_version").get();
    expect(version).toEqual({ user_version: CONVERSATIONS_STEPS.length + 1 });
});

test("a copy is one standalone file, and an arrival lands in memory and on disk", async () => {
    const [here, there] = [root(), root()];
    const source = heldInMemory(conversationsDbPath(there));
    writeOne(source, 1);
    writeOne(source, 2);
    const copy = join(here, "copy.db");
    await source.snapshot(copy);
    expect(readdirSync(here)).toEqual(["copy.db"]);

    const path = conversationsDbPath(here);
    const target = heldInMemory(path);
    target.db.exec("INSERT INTO conversation(id, record) VALUES ('c1', '{\"was\":\"here\"}'), ('c9', '{}')");
    const landed: (readonly string[])[] = [];
    expect(await target.adopt(copy, (ids) => landed.push(ids))).toEqual(["c1", "c2"]);
    expect(landed).toEqual([["c1", "c2"]]);
    expect(onDisk(path)).toEqual(rowsIn(target.db));
    expect(idsOnDisk(path)).toEqual(["c1", "c2", "c9"]);
});

test("closing waits for what is owed", async () => {
    const path = join(root(), "kept.db");
    const file = openSqlite(path);
    file.exec("CREATE TABLE note (id INTEGER PRIMARY KEY, words TEXT) STRICT");
    const kept = memoryDatabase(file, path, { logger: heard().logger });
    kept.transaction(() => kept.db.prepare("INSERT INTO note(words) VALUES (?)").run("last"));
    await kept.close();
    expect(onDisk(path)).toEqual({ note: ['{"id":1,"words":"last"}'] });
});
