import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nothingPending, type PersistedAgent, sqliteAgentsStore } from "../conversations/registry/agents-store.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";
import { conversationUnit, conversationUnits, quarantineRoot } from "./conversation-units.js";
import { type ConversationsDb, conversationsDbPath, openConversationsDb } from "./conversations-db.js";
import { listLostConversations } from "./conversations-listed-again.js";
import { setAside } from "./memory/kept-file.js";

// What a boot on a full disk left until 2026-12-31: every conversation in a file renamed `.corrupt-<ms>`, an empty database
// in its place, and what the days since then did to the files of conversations nobody listed.

const LOST_AT = 1_790_000_000_000;
const NOW = LOST_AT + 5 * 24 * 60 * 60_000;
const logger = { info: () => undefined, warn: () => undefined };

const withFiles = (dir: string, words: string): void => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "said"), words);
};

const lose = (root: string, entries: readonly PersistedAgent[], at = LOST_AT, more: (db: ConversationsDb) => void = () => undefined): void => {
    const path = conversationsDbPath(root);
    const db = openConversationsDb(path);
    sqliteAgentsStore(db).save(entries);
    more(db);
    db.db.close();
    setAside(path, `${path}.corrupt-${String(at)}`);
};

const boot = (root: string) => {
    const db = openConversationsDb(conversationsDbPath(root));
    const listed = listLostConversations({ historyRoot: root, db, settled: nothingPending, logger, now: () => NOW });
    return { db, listed, entry: (id: string) => sqliteAgentsStore(db).load().find((one) => one.id === id) };
};

const asides = (root: string): string[] => readdirSync(root).filter((name) => /corrupt|damaged/u.test(name));

const worktree = (id: string): PersistedAgent => ({
    ...conversationEntry({ id }),
    placement: { kind: "worktree", branch: `agent/${id}`, repos: [{ repo: "site", base: "abc" }] },
});

test("conversations lost to a full disk are listed again with their files, wherever a sweep had put them", async () => {
    const root = mkdtempSync(join(tmpdir(), "listed-again-"));
    withFiles(conversationUnit(root, "standing"), "standing");
    withFiles(conversationUnit(root, "swept"), "swept");
    utimesSync(conversationUnit(root, "swept"), LOST_AT / 1000, LOST_AT / 1000);
    lose(root, [conversationEntry({ id: "standing" }), worktree("swept"), conversationEntry({ id: "deleted" })], LOST_AT, ({ db }) =>
        db.prepare("INSERT INTO checkpoint (conversation_id, message, anchor) VALUES ('swept', 3, '{}')").run(),
    );
    // Life went on: a new conversation, whose presence lets the sweeps judge what nobody lists.
    const since = openConversationsDb(conversationsDbPath(root));
    sqliteAgentsStore(since).save([conversationEntry({ id: "newer" })]);
    withFiles(conversationUnit(root, "newer"), "newer");
    const owners = { has: (id: string) => id === "newer" || id === "standing", any: () => true, recreated: false };
    expect((await conversationUnits(root, owners).sweep(NOW)).quarantined).toEqual(["swept"]);
    withFiles(join(root, "trash", `swept-checkout-${String(LOST_AT + 1)}`), "older work");
    withFiles(join(root, "trash", `swept-checkout-${String(LOST_AT + 2)}`), "work");
    since.db.close();

    const first = boot(root);

    expect(first.listed).toEqual(["standing", "swept"]);
    expect(sqliteAgentsStore(first.db).load().map(({ id }) => id).toSorted()).toEqual(["newer", "standing", "swept"]);
    expect(first.entry("swept")?.placement).toMatchObject({ branch: "agent/swept", repos: [{ repo: "site", base: "abc" }] });
    expect(first.db.rowsOf("swept")["checkpoint"]).toHaveLength(1);
    expect(readFileSync(join(conversationUnit(root, "swept"), "said"), "utf8")).toBe("swept");
    expect(readFileSync(join(root, "worktrees", "swept", "said"), "utf8")).toBe("work");
    expect(readdirSync(quarantineRoot(root))).toEqual([]);
    expect(asides(root)).toEqual([]);
    expect(readdirSync(join(root, "trash"))).toContain(`conversations.db-${String(NOW)}`);

    // One the owner deletes now stays deleted.
    sqliteAgentsStore(first.db).remove(["swept"]);
    first.db.db.close();
    const second = boot(root);
    expect(second.listed).toEqual([]);
    expect(second.entry("swept")).toBeUndefined();
});

test("nothing of a conversation listed again starts by itself, and what its people had written waits for them", () => {
    const root = mkdtempSync(join(tmpdir(), "listed-again-"));
    withFiles(conversationUnit(root, "busy"), "busy");
    const item = (messageId: string, more: object = {}) => ({ messageId, text: messageId, voice: "person", queuedAt: LOST_AT, revision: 1, turn: {}, ...more });
    lose(root, [conversationEntry({ id: "busy" })], LOST_AT, ({ db }) => {
        const { record } = db.prepare("SELECT record FROM conversation").get() as { record: string };
        const queue = { items: [item("written"), item("booked", { until: LOST_AT + 60_000 }), item("go-on", { continues: true, until: LOST_AT + 60_000 })], revision: 4, paused: "scheduled", until: LOST_AT + 60_000 };
        db.prepare("UPDATE conversation SET record = ?").run(JSON.stringify({ ...JSON.parse(record), queue, landMarks: { any: true }, limitHold: { any: true } }));
        db.prepare("INSERT INTO turn_journal (conversation_id, started_at, attempts, turn) VALUES ('busy', 1, 1, '{}')").run();
        db.prepare("INSERT INTO watch (id, conversation_id, entry) VALUES ('w', 'busy', '{}')").run();
    });

    const { db } = boot(root);

    const rows = db.rowsOf("busy");
    expect(Object.keys(rows)).toEqual(["conversation"]);
    const record = rows["conversation"]?.[0]?.["record"] as Record<string, unknown>;
    expect(record["queue"]).toEqual({ items: [item("written"), item("booked")], revision: 5, paused: "stopped" });
    expect(record).not.toHaveProperty("landMarks");
    expect(record).not.toHaveProperty("limitHold");
});

test("a conversation lost twice comes back as it was last, and one that was opened again keeps what it is now", () => {
    const root = mkdtempSync(join(tmpdir(), "listed-again-"));
    for (const id of ["twice", "again"]) {
        withFiles(conversationUnit(root, id), id);
    }
    const on = (id: string, sessionId: string) => ({ ...conversationEntry({ id }), sessionId });
    lose(root, [on("twice", "first"), on("again", "first")], LOST_AT);
    lose(root, [on("twice", "second")], LOST_AT + 1);
    const now = openConversationsDb(conversationsDbPath(root));
    sqliteAgentsStore(now).save([on("again", "now")]);
    now.db.close();

    const { listed, entry } = boot(root);

    expect(listed).toEqual(["twice"]);
    expect(entry("twice")?.sessionId).toBe("second");
    expect(entry("again")?.sessionId).toBe("now");
    expect(asides(root)).toEqual([]);
});

test("a file that is damaged after all is kept under another name, and one from an older build is read by the columns it has", () => {
    const root = mkdtempSync(join(tmpdir(), "listed-again-"));
    withFiles(conversationUnit(root, "older"), "older");
    lose(root, [worktree("older")], LOST_AT, ({ db }) => db.exec("ALTER TABLE conversation_repo DROP COLUMN landed_from"));
    writeFileSync(`${conversationsDbPath(root)}.corrupt-${String(LOST_AT + 1)}`, "SQLite format 3\0 and then nothing of the kind".padEnd(8192, "x"));

    const { listed, entry } = boot(root);

    expect(listed).toEqual(["older"]);
    expect(entry("older")?.placement).toMatchObject({ repos: [{ repo: "site", base: "abc" }] });
    expect(asides(root)).toEqual([`conversations.db.damaged-${String(LOST_AT + 1)}`]);
    expect(existsSync(`${conversationsDbPath(root)}.corrupt-${String(LOST_AT)}`)).toBe(false);
});
