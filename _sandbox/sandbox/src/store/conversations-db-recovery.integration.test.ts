import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmdirSync, rmSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { HISTORY_ROOT } from "@intentic/constants";
import { sqliteAgentsStore } from "../conversations/registry/agents-store.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";
import { conversationUnit } from "./conversation-units.js";
import { openConversationsDbAtBoot } from "./conversations-db-recovery.js";
import { conversationsDbPath, ConversationsUpgradeError, openConversationsDb } from "./conversations-db.js";
import { clearManifestProblems, manifestProblems } from "./manifest/manifest-problems.js";

// Whatever state the conversation database is found in at boot, the daemon comes up on one, deletes nothing, and says
// what it did. Each case stands a real file up on a temp history volume.

const NOW = 1_790_000_000_000;
const errors: object[] = [];
const logger = {
    error: (fields: object): void => {
        errors.push(fields);
    },
};

beforeEach(() => {
    clearManifestProblems();
    errors.length = 0;
});
afterEach(() => clearManifestProblems());

const historyRoot = (): string => mkdtempSync(join(tmpdir(), "conversations-db-recovery-"));
const withUnit = (root: string, id: string): void => {
    mkdirSync(conversationUnit(root, id), { recursive: true });
};
const boot = (root: string, check = false) => openConversationsDbAtBoot({ historyRoot: root, check, logger, now: () => NOW });
// The whole-file problem the owner is shown, as the report names it.
const reported = (root: string) => manifestProblems(join(root, "work"), root).find((report) => report.path === `${HISTORY_ROOT}/conversations.db`)?.problems;

// A database with rows in it, closed, as a previous run left it: checkpointed, so every row is in the file itself and a
// byte changed there is not shadowed by a newer copy of its page in the log.
const populated = (root: string, ids: readonly string[]): void => {
    const db = openConversationsDb(conversationsDbPath(root));
    sqliteAgentsStore(db).save(ids.map((id) => conversationEntry({ id })));
    db.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.db.close();
};

test("a volume with nothing on it is a first boot, and a sound database opens as it is, checked or not", () => {
    const root = historyRoot();
    const first = boot(root);
    expect(first.recovery).toBeUndefined();
    first.db.db.close();
    populated(root, ["kept"]);
    for (const check of [false, true]) {
        const { db, recovery } = boot(root, check);
        expect(recovery).toBeUndefined();
        expect(sqliteAgentsStore(db).load().map(({ id }) => id)).toEqual(["kept"]);
        db.db.close();
    }
});

test("a database gone while conversation folders remain is made again empty, flagged, and reported", () => {
    const root = historyRoot();
    withUnit(root, "one");
    withUnit(root, "two");
    // What a crash between creating the file and its first write leaves: read as gone.
    writeFileSync(conversationsDbPath(root), "");

    const { db, recovery } = boot(root);

    expect(recovery).toEqual({ kind: "missing", directories: 2 });
    expect(sqliteAgentsStore(db).any()).toBe(false);
    expect(reported(root)).toHaveLength(1);
    expect(errors).toHaveLength(1);
});

test("a file that is not a database is set aside with its sidecars, never deleted, and an empty one made", () => {
    const root = historyRoot();
    const path = conversationsDbPath(root);
    writeFileSync(path, "not a database at all, just bytes that happen to sit where one should");
    writeFileSync(`${path}-wal`, "a log of nothing");
    withUnit(root, "one");

    const { db, recovery } = boot(root);

    const aside = `${path}.corrupt-${String(NOW)}`;
    expect(recovery).toMatchObject({ kind: "replaced", aside, reason: expect.stringContaining("not a database") });
    expect(readFileSync(aside, "utf8")).toBe("not a database at all, just bytes that happen to sit where one should");
    expect(readFileSync(`${aside}-wal`, "utf8")).toBe("a log of nothing");
    expect(sqliteAgentsStore(db).any()).toBe(false);
    // Nothing of the salvage attempt is left behind beside the database.
    expect(readdirSync(root).filter((name) => name.includes("salvag"))).toEqual([]);
    // The owner is told where the damaged file is kept.
    expect(reported(root)?.[0]?.fix).toContain(`${HISTORY_ROOT}/conversations.db.corrupt-${String(NOW)}`);
});

// Bumps the header's count of free pages past what the file holds: SQLite's quick check reports it, while every row
// still reads, which is the damage a copy can get past.
const miscountFreePages = (path: string): void => {
    const count = readFileSync(path).readUInt32BE(36);
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(count + 5);
    const fd = openSync(path, "r+");
    try {
        writeSync(fd, bytes, 0, 4, 36);
    } finally {
        closeSync(fd);
    }
};

test("damage the check finds after a run that died is set aside, and the rows that still read are copied into a new file", () => {
    const root = historyRoot();
    const path = conversationsDbPath(root);
    populated(root, ["alpha", "beta"]);
    miscountFreePages(path);
    const damaged = readFileSync(path);

    // Unchecked, the damage goes unseen: the check runs only after an unannounced death.
    const unchecked = boot(root, false);
    expect(unchecked.recovery).toBeUndefined();
    unchecked.db.db.close();

    const { db, recovery } = boot(root, true);

    const aside = `${path}.corrupt-${String(NOW)}`;
    expect(recovery).toEqual({ kind: "salvaged", aside, conversations: 2, reason: "the integrity check found damage: Freelist: size is 0 but should be 5" });
    expect(readFileSync(aside)).toEqual(damaged);
    expect(
        sqliteAgentsStore(db)
            .load()
            .map(({ id }) => id)
            .toSorted(),
    ).toEqual(["alpha", "beta"]);
    expect(db.db.prepare("PRAGMA quick_check").get()).toEqual({ quick_check: "ok" });
});

// A sound file the upgrade fails on is the build's fault, not the file's: setting it aside would tell the owner a healthy
// database was damaged. A table from before the baseline, which the baseline's index cannot be built on, stands in for a
// step that throws: the file passes SQLite's own check, the upgrade is what fails.
test("a sound database this build cannot upgrade is left where it is, and the boot fails rather than run without it", () => {
    const root = historyRoot();
    const path = conversationsDbPath(root);
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE watch (id TEXT PRIMARY KEY); INSERT INTO watch (id) VALUES ('armed')");
    old.close();

    for (const check of [false, true]) {
        expect(() => boot(root, check)).toThrow(ConversationsUpgradeError);
    }

    expect(() => boot(root)).toThrow(
        "the conversation database is sound, but this build could not bring it to its schema (no such column: conversation_id); it was left as it is",
    );
    expect(readdirSync(root).filter((name) => name.includes("corrupt") || name.includes("salvag"))).toEqual([]);
    const kept = new DatabaseSync(path);
    expect(kept.prepare("SELECT id FROM watch").all()).toEqual([{ id: "armed" }]);
    expect(kept.prepare("PRAGMA user_version").get()).toEqual({ user_version: 0 });
    kept.close();
    expect(reported(root)).toBeUndefined();
    expect(errors).toEqual([]);
});

test("a volume that refuses even a new file leaves the daemon up on a database in memory, and says so", () => {
    const base = historyRoot();
    // A history root that is a file: nothing can be made under it.
    const root = join(base, "history");
    writeFileSync(root, "");

    const { db, recovery } = boot(root);

    expect(recovery).toMatchObject({ kind: "memory", reason: expect.any(String) });
    expect(db.path).toBe(":memory:");
    sqliteAgentsStore(db).save([conversationEntry({ id: "for-now" })]);
    expect(sqliteAgentsStore(db).any()).toBe(true);
    expect(reported(root)).toHaveLength(1);
});

const idsIn = (db: ReturnType<typeof openConversationsDb>): readonly string[] =>
    sqliteAgentsStore(db)
        .load()
        .map(({ id }) => id)
        .toSorted();

// A DISK THAT REFUSES SAYS NOTHING OF THE FILE (2026-12-31). A link to nowhere standing where SQLite wants a file of its own
// is a file the disk will not make, which is what a full disk is to it; _tools/e2e/faults fills a real one.
const refuse = (path: string): void => symlinkSync(join(dirname(path), "no", "such", "place"), path);

test("a sound database opens on a disk with no room for the file SQLite keeps beside it, and nothing is set aside", () => {
    const root = historyRoot();
    const path = conversationsDbPath(root);
    populated(root, ["alpha", "beta"]);
    refuse(`${path}-shm`);

    for (const check of [false, true]) {
        const { db, recovery } = boot(root, check);
        expect(recovery).toBeUndefined();
        expect(idsIn(db)).toEqual(["alpha", "beta"]);
        sqliteAgentsStore(db).save([conversationEntry({ id: "alpha" })]);
        db.db.close();
    }
    expect(readdirSync(root).filter((name) => name.includes("corrupt"))).toEqual([]);
    expect(errors).toEqual([]);
});

test("a sound database the disk will not open at all stays where it is, and the next boot reads it", () => {
    const root = historyRoot();
    const path = conversationsDbPath(root);
    populated(root, ["alpha", "beta"]);
    const before = readFileSync(path);
    const refused = [`${path}-shm`, `${path}-wal`];
    refused.forEach(refuse);

    const { db, recovery } = boot(root);

    expect(recovery).toMatchObject({ kind: "memory", reason: expect.any(String) });
    sqliteAgentsStore(db).save([conversationEntry({ id: "for-now" })]);
    expect(readFileSync(path)).toEqual(before);
    expect(readdirSync(root).filter((name) => name.includes("corrupt"))).toEqual([]);
    expect(reported(root)?.[0]?.fix).toContain("the earlier conversations are listed again");

    for (const link of refused) {
        rmSync(link);
    }
    const next = boot(root);
    expect(next.recovery).toBeUndefined();
    expect(idsIn(next.db)).toEqual(["alpha", "beta"]);
});

test("a damaged database the disk has no room to copy is left for a boot that has", () => {
    const root = historyRoot();
    const path = conversationsDbPath(root);
    populated(root, ["alpha", "beta"]);
    miscountFreePages(path);
    const damaged = readFileSync(path);
    // Where the copy of what still reads is made.
    mkdirSync(`${path}.salvaged`);

    expect(boot(root, true).recovery).toMatchObject({ kind: "memory" });
    expect(readFileSync(path)).toEqual(damaged);

    rmdirSync(`${path}.salvaged`);
    const { db, recovery } = boot(root, true);
    expect(recovery).toMatchObject({ kind: "salvaged", conversations: 2 });
    expect(idsIn(db)).toEqual(["alpha", "beta"]);
});
