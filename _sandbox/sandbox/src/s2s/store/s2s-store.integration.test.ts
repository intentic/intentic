import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { generateKeySet, openEnvelope, sealEnvelope, signIdentity, uuidv7 } from "@intentic/sandbox-contract/s2s";
import { AT_REST_KEY_FILE_ENV } from "@intentic/sandbox-contract/schemas/data-protection";
import type { S2sPayload } from "@intentic/sandbox-contract/schemas/s2s";
import { AT_REST_PREVIOUS_KEY_FILE_ENV, AtRestKeyError, loadAtRestSealer } from "../../store/encryption/at-rest.js";
import type { StepContext, StepPlan } from "../../store/evolution/state-steps.js";
import { sqliteOutboxRows } from "../messages/outbox-rows.js";
import { type Arrived, type NewMessage, sqliteThreadsStore } from "../messages/threads-store.js";
import { sqliteSeenIds } from "../seen-ids.js";
import { adoptS2sSnapshot, openS2sDb, resealS2sDb, type S2sDb, s2sDbPath, s2sSchemaStep, snapshotS2sOpened } from "./s2s-db.js";
import { importedMarkerOf, s2sFilesLeftoversStep, s2sIntoDatabaseStep } from "./s2s-import.js";

// The message store: what a message says never sits on the disk in the clear while an at-rest key is configured (the
// database, its WAL, the envelopes kept), it opens again as it was filed, a key rotation seals it again, and the files
// from before s2s.db move in under the journal's two steps.

const saved = { key: process.env[AT_REST_KEY_FILE_ENV], previous: process.env[AT_REST_PREVIOUS_KEY_FILE_ENV] };
afterAll(() => {
    for (const [name, value] of [
        [AT_REST_KEY_FILE_ENV, saved.key],
        [AT_REST_PREVIOUS_KEY_FILE_ENV, saved.previous],
    ] as const) {
        if (value === undefined) {
            delete process.env[name];
        } else {
            process.env[name] = value;
        }
    }
});

const keyFile = (dir: string, name: string): string => {
    const path = join(dir, name);
    writeFileSync(path, randomBytes(32));
    return path;
};
const useKeys = (current: string | undefined, previous?: string): void => {
    for (const [name, value] of [
        [AT_REST_KEY_FILE_ENV, current],
        [AT_REST_PREVIOUS_KEY_FILE_ENV, previous],
    ] as const) {
        if (value === undefined) {
            delete process.env[name];
        } else {
            process.env[name] = value;
        }
    }
};

// Everything on the disk under the history volume, as one string: what a copy of it would hand anyone.
const onDiskText = (history: string): string =>
    readdirSync(history, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(join(entry.parentPath, entry.name)).toString("latin1"))
        .join("\n");

const NOW = 1_800_000_000_000;
const FAR = signIdentity({ sandbox: "far", name: "far", host: "far.example", domains: [], issuedAt: NOW }, generateKeySet());
const SECRET_TEXT = "the launch codes are in the second drawer";
const FILE_TEXT = "quarterly numbers, do not forward";

const sent = (id: string): NewMessage => ({
    id,
    direction: "out",
    kind: "message",
    subject: "plans",
    text: SECRET_TEXT,
    attachments: [{ name: "numbers.txt", size: FILE_TEXT.length }],
    sentAt: NOW,
    read: true,
    delivery: { state: "queued", attempts: 0 },
    by: { kind: "person", email: "ada@example.com" },
});

const filesKept = (store: S2sDb, message: string): number => Number(store.db.prepare("SELECT count(*) AS n FROM file WHERE message = ?").get(message)?.["n"]);

interface Received {
    readonly arrived: Arrived;
    readonly message: NewMessage;
}

// An envelope sealed to this sandbox and opened as admission opens it: what a received message is filed with.
const arrivedMessage = (): Received => {
    const sender = generateKeySet();
    const me = generateKeySet();
    const payload: S2sPayload = { kind: "message", subject: "from far", text: SECRET_TEXT, attachments: [{ name: "far.txt", data: Buffer.from(FILE_TEXT).toString("base64") }] };
    const envelope = sealEnvelope({
        addressing: { from: "far.example", to: "here.example", kind: "message", thread: "w-1", as: "grace@example.com", hops: 0, sentAt: NOW },
        payload,
        sender,
        recipient: me.public,
    });
    const opened = openEnvelope(envelope, { sender: sender.public, keys: [me] });
    if (!opened.ok) {
        throw new Error("the envelope did not open");
    }
    return {
        arrived: { envelope, key: opened.key },
        message: { id: envelope.id, direction: "in", kind: "message", subject: "from far", text: SECRET_TEXT, attachments: [{ name: "far.txt", size: FILE_TEXT.length }], sentAt: NOW, receivedAt: NOW + 1, read: false },
    };
};

test("with a key configured, what messages say is sealed on disk and opens again as filed", async () => {
    const root = mkdtempSync(join(tmpdir(), "s2s-store-"));
    const history = join(root, "history");
    useKeys(keyFile(root, "key"));
    const store = openS2sDb(history);
    const threads = sqliteThreadsStore(store);

    const sentId = uuidv7(NOW);
    const out = await threads.file({ contact: "c-1" }, sent(sentId), [{ name: "numbers.txt", bytes: Buffer.from(FILE_TEXT) }]);
    const { arrived, message } = arrivedMessage();
    const inbound = await threads.file({ contact: "c-1", wire: "w-1" }, message, [{ name: "far.txt", bytes: Buffer.from(FILE_TEXT) }], arrived);
    expect([out.kind, inbound.kind]).toEqual(["filed", "filed"]);
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");

    // Neither the words, the files, their names, who sent it here, nor the person the envelope travelled for.
    const disk = onDiskText(history);
    for (const said of [SECRET_TEXT, FILE_TEXT, "numbers.txt", "far.txt", "ada@example.com", "grace@example.com", "plans"]) {
        expect(disk.includes(said)).toBe(false);
    }
    expect(store.db.prepare("SELECT count(*) AS n FROM envelope WHERE message = ?").get(message.id)?.["n"]).toBe(1);

    if (out.kind !== "filed" || inbound.kind !== "filed") {
        throw new Error("not filed");
    }
    const listed = await threads.list();
    expect(listed.find((thread) => thread.id === out.thread)?.messages[0]).toMatchObject({
        text: SECRET_TEXT,
        subject: "plans",
        by: { kind: "person", email: "ada@example.com" },
        delivery: { state: "queued", attempts: 0 },
    });
    expect(listed.find((thread) => thread.id === inbound.thread)?.messages[0]).toMatchObject({ text: SECRET_TEXT, direction: "in", read: false });
    // Each file from a sealed row of its own, the received one's beside the envelope it came in.
    expect((await threads.fileOf(sentId, "numbers.txt"))?.toString()).toBe(FILE_TEXT);
    expect((await threads.fileOf(message.id, "far.txt"))?.toString()).toBe(FILE_TEXT);
    expect(await threads.fileOf(message.id, "numbers.txt")).toBeUndefined();
    expect(filesKept(store, message.id)).toBe(1);

    expect((await threads.markRead(inbound.thread))?.id).toBe(message.id);
    expect(await threads.changeMessage(out.thread, sentId, (held) => ({ ...held, theyReadAt: NOW + 5 }))).toBe(true);
    expect((await threads.get(out.thread))?.messages[0]).toMatchObject({ theyReadAt: NOW + 5, text: SECRET_TEXT });
    expect((await threads.ofMessage(message.id))?.id).toBe(inbound.thread);
    expect(await threads.byWire("c-1", "w-1")).toMatchObject({ id: inbound.thread });

    // An id another contact's thread holds is refused, never written over it.
    expect((await threads.file({ contact: "c-2" }, { ...message, direction: "out" }, [])).kind).toBe("taken");

    // Removing a thread takes its envelopes with it.
    expect(await threads.remove(inbound.thread)).toBe(true);
    expect(store.db.prepare("SELECT count(*) AS n FROM envelope").get()?.["n"]).toBe(0);

    // Without the key, sealed values are refused rather than read as something else.
    useKeys(undefined);
    await expect(threads.list()).rejects.toBeInstanceOf(AtRestKeyError);
});

test("a received message filed before its files had rows gets them all from its envelope, once, when one is asked for", async () => {
    const root = mkdtempSync(join(tmpdir(), "s2s-store-unpacked-"));
    useKeys(keyFile(root, "key"));
    const store = openS2sDb(join(root, "history"));
    const threads = sqliteThreadsStore(store);
    const { arrived, message } = arrivedMessage();
    await threads.file({ contact: "c-1", wire: "w-1" }, message, [{ name: "far.txt", bytes: Buffer.from(FILE_TEXT) }], arrived);
    store.db.prepare("DELETE FROM file WHERE message = ?").run(message.id);

    // A name it does not carry opens nothing.
    expect(await threads.fileOf(message.id, "other.txt")).toBeUndefined();
    expect(filesKept(store, message.id)).toBe(0);
    expect((await threads.fileOf(message.id, "far.txt"))?.toString()).toBe(FILE_TEXT);
    expect(filesKept(store, message.id)).toBe(1);
    // Read from its row from here on: the envelope is not needed for it again.
    store.db.prepare("DELETE FROM envelope WHERE message = ?").run(message.id);
    expect((await threads.fileOf(message.id, "far.txt"))?.toString()).toBe(FILE_TEXT);
});

test("a file's picture is sealed beside it, sealed again with a new key, left out of a bundle, and goes with its message", async () => {
    const root = mkdtempSync(join(tmpdir(), "s2s-store-pictures-"));
    const history = join(root, "history");
    const first = keyFile(root, "first.key");
    useKeys(first);
    const store = openS2sDb(history);
    const threads = sqliteThreadsStore(store);
    const id = uuidv7(NOW);
    const filed = await threads.file({ contact: "c-1" }, sent(id), [{ name: "numbers.txt", bytes: Buffer.from(FILE_TEXT) }]);
    const drawn = Buffer.from("a picture of the numbers");

    expect(await threads.pictureOf(id, "numbers.txt", "image/avif")).toBeUndefined();
    await threads.keepPicture(id, "numbers.txt", "image/avif", drawn);
    expect(await threads.pictureOf(id, "numbers.txt", "image/avif")).toEqual({ kind: "made", bytes: drawn });
    // One encoding is not another's.
    expect(await threads.pictureOf(id, "numbers.txt", "image/webp")).toBeUndefined();
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(onDiskText(history).includes(drawn.toString())).toBe(false);

    useKeys(keyFile(root, "second.key"), first);
    resealS2sDb(store, await loadAtRestSealer());
    useKeys(join(root, "second.key"));
    expect(await threads.pictureOf(id, "numbers.txt", "image/avif")).toEqual({ kind: "made", bytes: drawn });

    const snapshot = join(root, "snapshot.db");
    snapshotS2sOpened(store, await loadAtRestSealer(), snapshot);
    expect(readFileSync(snapshot).toString("latin1").includes(drawn.toString())).toBe(false);

    // Nothing smaller to draw is said for every encoding; a file the message does not carry keeps nothing.
    await threads.keepPicture(id, "numbers.txt", "image/webp", undefined);
    expect(await threads.pictureOf(id, "numbers.txt", "image/webp")).toEqual({ kind: "none" });
    await threads.keepPicture(id, "other.png", "image/webp", drawn);
    expect(await threads.pictureOf(id, "other.png", "image/webp")).toBeUndefined();

    expect(await threads.remove(filed.kind === "filed" ? filed.thread : "")).toBe(true);
    expect(store.db.prepare("SELECT count(*) AS n FROM picture").get()?.["n"]).toBe(0);
});

test("a database from before pictures is upgraded by its boot step, its messages as they were", async () => {
    const root = mkdtempSync(join(tmpdir(), "s2s-store-upgrade-"));
    const history = join(root, "history");
    useKeys(undefined);
    expect(await s2sSchemaStep.plan(onDisk(history))).toBeUndefined();
    const id = uuidv7(NOW);
    const before = openS2sDb(history);
    await sqliteThreadsStore(before).file({ contact: "c-1" }, sent(id), [{ name: "numbers.txt", bytes: Buffer.from(FILE_TEXT) }]);
    before.db.exec("DROP TABLE picture; DROP TABLE meta; PRAGMA user_version = 1");
    before.db.close();

    const plan = await s2sSchemaStep.plan(onDisk(history));
    expect(plan?.changes).toHaveLength(2);
    expect(plan?.touches).toContain(s2sDbPath(history));
    await apply(plan);
    expect(await s2sSchemaStep.plan(onDisk(history))).toBeUndefined();
    const threads = sqliteThreadsStore(openS2sDb(history));
    expect((await threads.fileOf(id, "numbers.txt"))?.toString()).toBe(FILE_TEXT);
    await threads.keepPicture(id, "numbers.txt", "image/webp", undefined);
    expect(await threads.pictureOf(id, "numbers.txt", "image/webp")).toEqual({ kind: "none" });
});

test("with no key, values are stored as they are; a key configured later seals them, and a rotation seals them again", async () => {
    const root = mkdtempSync(join(tmpdir(), "s2s-store-plain-"));
    const history = join(root, "history");
    useKeys(undefined);
    const store = openS2sDb(history);
    const threads = sqliteThreadsStore(store);
    await threads.file({ contact: "c-1" }, sent(uuidv7(NOW)), [{ name: "numbers.txt", bytes: Buffer.from(FILE_TEXT) }]);
    const entryId = uuidv7(NOW + 1);
    await sqliteOutboxRows(store).insert(
        {
            id: entryId,
            contact: "c-1",
            recipient: { address: "far.example", document: FAR },
            payload: { kind: "message", text: SECRET_TEXT, attachments: [] },
            hops: 0,
            state: "waiting",
            firstAt: NOW,
            attempts: 0,
            nextAt: NOW,
        },
        [{ name: "draft.txt", bytes: Buffer.from(FILE_TEXT) }],
    );
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(readFileSync(s2sDbPath(history)).toString("latin1").includes(SECRET_TEXT)).toBe(true);

    const first = keyFile(root, "first");
    useKeys(first);
    expect(resealS2sDb(store, await loadAtRestSealer())).toBeGreaterThan(0);
    expect(onDiskText(history).includes(SECRET_TEXT)).toBe(false);
    expect(onDiskText(history).includes(FILE_TEXT)).toBe(false);
    expect((await threads.list())[0]?.messages[0]?.text).toBe(SECRET_TEXT);
    const firstSealer = await loadAtRestSealer();
    expect(store.db.prepare("SELECT value FROM meta WHERE key = 'resealed_key_id'").get()?.["value"]).toBe(firstSealer.keyId);
    expect(resealS2sDb(store, firstSealer)).toBe(0);

    // Writing with no key clears the marker so re-enabling the same key still reseals the new plain rows.
    useKeys(undefined);
    const plainAfterSeal = uuidv7(NOW + 10);
    await threads.file({ contact: "c-2" }, sent(plainAfterSeal), []);
    expect(store.db.prepare("SELECT value FROM meta WHERE key = 'resealed_key_id'").get()).toBeUndefined();
    useKeys(first);
    expect(resealS2sDb(store, await loadAtRestSealer())).toBeGreaterThan(0);
    expect(store.db.prepare("SELECT value FROM meta WHERE key = 'resealed_key_id'").get()?.["value"]).toBe(firstSealer.keyId);

    // A rotation: the new key with the old one beside it seals everything again; then the old one is not needed.
    const second = keyFile(root, "second");
    useKeys(second);
    await expect(threads.list()).rejects.toBeInstanceOf(AtRestKeyError);
    useKeys(second, first);
    expect(resealS2sDb(store, await loadAtRestSealer())).toBeGreaterThan(0);
    useKeys(second);
    expect((await threads.list())[0]?.messages[0]?.text).toBe(SECRET_TEXT);
    expect((await sqliteOutboxRows(store).staged(entryId))[0]?.data).toBe(Buffer.from(FILE_TEXT).toString("base64"));
});

test("with no key, bytes that start as a sealed value would are kept and read back as they are", async () => {
    const root = mkdtempSync(join(tmpdir(), "s2s-store-lookalike-"));
    useKeys(undefined);
    const store = openS2sDb(join(root, "history"));
    const lookalike = Buffer.concat([Buffer.from("INTENTIC-ENCB-v1", "ascii"), randomBytes(80)]);
    const id = uuidv7(NOW);
    await sqliteThreadsStore(store).file({ contact: "c-1" }, { ...sent(id), attachments: [{ name: "odd.bin", size: lookalike.length }] }, [{ name: "odd.bin", bytes: lookalike }]);
    expect(await sqliteThreadsStore(store).fileOf(id, "odd.bin")).toEqual(lookalike);
    useKeys(keyFile(root, "key"));
    expect(resealS2sDb(store, await loadAtRestSealer())).toBeGreaterThan(0);
    expect(await sqliteThreadsStore(store).fileOf(id, "odd.bin")).toEqual(lookalike);
});

test("a bundle carries the store opened, and the sandbox it lands in seals it under its own key", async () => {
    const root = mkdtempSync(join(tmpdir(), "s2s-store-bundle-"));
    useKeys(keyFile(root, "here.key"));
    const here = openS2sDb(join(root, "here"));
    const id = uuidv7(NOW);
    await sqliteThreadsStore(here).file({ contact: "c-1" }, sent(id), [{ name: "numbers.txt", bytes: Buffer.from(FILE_TEXT) }]);
    await sqliteSeenIds(here, () => NOW).add("seen-1");
    const snapshot = join(root, "snapshot.db");
    snapshotS2sOpened(here, await loadAtRestSealer(), snapshot);
    expect(readFileSync(snapshot).toString("latin1").includes(SECRET_TEXT)).toBe(true);

    useKeys(keyFile(root, "there.key"));
    const there = openS2sDb(join(root, "there"));
    expect(adoptS2sSnapshot(there, await loadAtRestSealer(), snapshot)).toBe(4);
    expect(adoptS2sSnapshot(there, await loadAtRestSealer(), snapshot)).toBe(0);
    there.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(onDiskText(join(root, "there")).includes(SECRET_TEXT)).toBe(false);
    const [thread] = await sqliteThreadsStore(there).list();
    expect(thread?.messages[0]?.text).toBe(SECRET_TEXT);
    expect((await sqliteThreadsStore(there).fileOf(id, "numbers.txt"))?.toString()).toBe(FILE_TEXT);
    expect(await sqliteSeenIds(there, () => NOW).has("seen-1")).toBe(true);
});

test("a bundle's thread that lands on one this sandbox holds for the same contact and wire joins it", async () => {
    const root = mkdtempSync(join(tmpdir(), "s2s-store-adopt-"));
    useKeys(keyFile(root, "one.key"));
    const here = openS2sDb(join(root, "here"));
    const first = uuidv7(NOW);
    await sqliteThreadsStore(here).file({ contact: "c-1", wire: "w-9" }, sent(first), []);
    const snapshot = join(root, "snapshot.db");
    snapshotS2sOpened(here, await loadAtRestSealer(), snapshot);

    const there = openS2sDb(join(root, "there"));
    const second = uuidv7(NOW + 1);
    const local = await sqliteThreadsStore(there).file({ contact: "c-1", wire: "w-9" }, { ...sent(second), sentAt: NOW + 1 }, []);
    expect(adoptS2sSnapshot(there, await loadAtRestSealer(), snapshot)).toBe(1);
    const threads = await sqliteThreadsStore(there).list();
    expect(threads).toHaveLength(1);
    expect(threads[0]?.id).toBe(local.kind === "filed" ? local.thread : "");
    expect(threads[0]?.messages.map((message) => message.id)).toEqual([first, second]);
});

/* THE MOVE FROM FILES */

const onDisk = (history: string): StepContext => ({
    roots: { history, workspace: join(history, "..", "workspace"), auth: join(history, "..", "auth") },
    read: async (path) => (existsSync(path) && statSync(path).isFile() ? readFileSync(path, "utf8") : undefined),
    list: async (dir) => (existsSync(dir) ? readdirSync(dir) : []),
    kind: async (path) => (existsSync(path) ? (statSync(path).isDirectory() ? "directory" : "file") : undefined),
});
const apply = async (plan: StepPlan | undefined): Promise<void> => {
    for (const [path, text] of plan?.writes ?? []) {
        if (text === undefined) {
            rmSync(path, { force: true });
        } else {
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, text);
        }
    }
    await plan?.effect?.();
};
const put = (path: string, text: string): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
};

test("the threads, the outbox and the ids taken move from their files into s2s.db, and their files go a boot later", async () => {
    const root = mkdtempSync(join(tmpdir(), "s2s-move-"));
    const history = join(root, "history");
    useKeys(keyFile(root, "key"));
    const message = sent(uuidv7(NOW));
    const { by: _by, ...older } = message;
    put(join(history, "s2s-threads", "t-old.json"), JSON.stringify({ contact: "c-1", wire: "t-old", subject: "plans", createdAt: NOW, messages: [older] }));
    put(join(history, "s2s-files", message.id, "numbers.txt"), FILE_TEXT);
    const entry = uuidv7(NOW + 2);
    put(
        join(history, "s2s-outbox", `${entry}.json`),
        JSON.stringify({
            contact: "c-1",
            recipient: { address: "far.example", document: FAR },
            payload: { kind: "receipt", of: message.id, read: true, at: NOW },
            hops: 0,
            state: "waiting",
            firstAt: NOW,
            attempts: 0,
            nextAt: NOW,
        }),
    );
    put(join(history, "s2s", "seen-ids.jsonl"), `${JSON.stringify({ id: "seen-1", at: NOW })}\n`);
    // A file this build cannot read stays where it is, and counts for nothing.
    put(join(history, "s2s-threads", "t-broken.json"), "{ not json");

    // Nothing is left behind for the leftovers step until the move has finished, and the move deletes nothing: a boot
    // cut off before its effect ran plans it again, from files still there.
    expect(await s2sFilesLeftoversStep.plan(onDisk(history))).toBeUndefined();
    const plan = await s2sIntoDatabaseStep.plan(onDisk(history));
    expect(plan?.writes.size).toBe(0);
    expect(plan?.touches).toContain(s2sDbPath(history));
    expect(plan?.touches).toContain(importedMarkerOf(history));
    expect((await s2sIntoDatabaseStep.plan(onDisk(history)))?.changes).toEqual(plan?.changes);
    await apply(plan);
    expect(await s2sIntoDatabaseStep.plan(onDisk(history))).toBeUndefined();

    const store = openS2sDb(history);
    const threads = sqliteThreadsStore(store);
    expect(await threads.get("t-old")).toMatchObject({ subject: "plans", messages: [{ id: message.id, text: SECRET_TEXT }] });
    expect((await threads.fileOf(message.id, "numbers.txt"))?.toString()).toBe(FILE_TEXT);
    expect(await sqliteSeenIds(store, () => NOW).has("seen-1")).toBe(true);
    expect((await sqliteOutboxRows(store).read(entry))?.payload).toEqual({ kind: "receipt", of: message.id, read: true, at: NOW });
    expect(existsSync(join(history, "s2s-threads", "t-old.json"))).toBe(true);

    // A file changed since the move (an older build wrote to it after a rollback) holds the leftovers back until moved.
    const changed = join(history, "s2s", "seen-ids.jsonl");
    put(changed, `${readFileSync(changed, "utf8")}${JSON.stringify({ id: "seen-2", at: NOW })}\n`);
    expect(await s2sFilesLeftoversStep.plan(onDisk(history))).toBeUndefined();
    await apply(await s2sIntoDatabaseStep.plan(onDisk(history)));
    expect(await sqliteSeenIds(store, () => NOW).has("seen-2")).toBe(true);

    // A boot later: every file the database now holds goes, the marker last.
    const leftovers = await s2sFilesLeftoversStep.plan(onDisk(history));
    expect([...(leftovers?.writes.keys() ?? [])]).toEqual([
        join(history, "s2s-threads", "t-old.json"),
        join(history, "s2s-outbox", `${entry}.json`),
        join(history, "s2s", "seen-ids.jsonl"),
        join(history, "s2s-files", message.id, "numbers.txt"),
        importedMarkerOf(history),
    ]);
    await apply(leftovers);
    expect(await s2sIntoDatabaseStep.plan(onDisk(history))).toBeUndefined();
    expect(await s2sFilesLeftoversStep.plan(onDisk(history))).toBeUndefined();
    expect((await threads.fileOf(message.id, "numbers.txt"))?.toString()).toBe(FILE_TEXT);
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(onDiskText(history).includes(SECRET_TEXT)).toBe(false);
    expect(existsSync(join(history, "s2s-threads", "t-broken.json"))).toBe(true);
});
