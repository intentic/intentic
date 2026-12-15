import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { S2sContactSchema, S2sGrantsSchema, S2sPairingAnswerSchema, type S2sGrantsInput } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { Caller } from "../../auth/auth.js";
import { createWorkspaceTrash } from "../../workspace/files/trash/workspace-trash.js";
import { createTextSearch } from "../../workspace/text-search.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import { filesCallHandlers } from "../files/files-calls.js";
import { createFilesHints } from "../files/files-hints.js";
import { fileHashes } from "../files/files-listing.js";
import { type MirrorRecord, fileMirrorStore } from "../files/mirror-store.js";
import { createContactMirrors } from "../files/mirrors.js";
import { type S2sDaemon, s2sDaemon, until } from "../s2s.testing.js";

// FILES SHARED BETWEEN TWO SANDBOXES, each its real identity, contacts and calls door on a port: b shares folders of its
// workspace, a keeps a mirror of what it may read under refs/mirrors. Proven here: a mirror holds what the grant shares
// and nothing beside it (no other folder, no link leading out); reads and searches stop at the same line; a change made
// by call is checked against what the file holds and lands in b's audit trail; b's word that its files moved reaches a's
// mirror on its own; a person-scoped contact reaches only what that person's areas there hold, is copied only into a
// sandbox that person owns, and a grant withdrawn empties the mirror.

const quiet = { info: () => undefined, warn: () => undefined };
const OWNER_B = "owner@b.test";
const ADA = "ada@acme.test";
const AREAS = [{ id: "handbook", folders: ["docs/handbook"] }];
const sha = (value: string): string => createHash("sha256").update(value).digest("hex");

let open: S2sDaemon[] = [];
afterEach(async () => {
    await Promise.all(open.map((made) => made.close()));
    open = [];
});

const put = (root: string, path: string, value: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), value);
};

interface Pair {
    readonly a: S2sDaemon;
    readonly b: S2sDaemon;
    // b's workspace, which it shares from; a's, which holds the mirror.
    readonly shared: string;
    readonly mirrored: string;
    readonly audits: AuditEvent[];
}

// Ada owns a, and collaborates on b where her areas hold only the handbook.
const sandboxes = async (): Promise<Pair> => {
    const a = await s2sDaemon("a", { roster: { [ADA]: { email: ADA, tier: "owner" } satisfies Caller } });
    const b = await s2sDaemon("b", {
        roster: { [OWNER_B]: { email: OWNER_B, tier: "owner" }, [ADA]: { email: ADA, tier: "collaborator", agents: "run", areas: ["handbook"] } satisfies Caller },
    });
    open.push(a, b);
    const shared = join(b.root, "workspace");
    put(shared, "docs/handbook/a.md", "alpha handbook");
    put(shared, "docs/notes.md", "notes");
    put(shared, "secret/x.md", "secret alpha");
    symlinkSync("../secret/x.md", join(shared, "docs", "link.md"));
    const audits: AuditEvent[] = [];
    b.s2s.calls.door.serve(
        filesCallHandlers({
            root: shared,
            areas: async () => AREAS,
            listing: { root: shared, rgPath: undefined, hashes: fileHashes() },
            textSearch: createTextSearch({ rgPath: undefined }),
            trash: createWorkspaceTrash(join(b.root, "trash")).put,
            wrote: () => undefined,
            audit: (event) => audits.push(event),
            logger: quiet,
        }),
    );
    return { a, b, shared, mirrored: join(a.root, "workspace"), audits };
};

// b grants a what `grants` says, as its owner or, for a person's own route, as that person on both sides.
const pair = async ({ a, b }: Pair, grants: S2sGrantsInput, as?: string): Promise<{ readonly row: ContactRow; readonly theirs: string }> => {
    const scope = as === undefined ? "sandbox" : "person";
    const document = await a.identity().document();
    const answered = await b.http(as ?? b.owner, "POST", "/s2s/pairings", { document, scope, grants });
    expect(answered.status).toBe(200);
    const answer = S2sPairingAnswerSchema.parse(answered.body);
    const made = S2sContactSchema.parse((await a.http(as ?? a.owner, "POST", "/s2s/contacts/paired", { answer, scope, grants: {} })).body);
    const row = await a.s2s.contacts.get(made.id);
    if (row === undefined) {
        throw new Error("a filed no contact for b");
    }
    return { row, theirs: answer.contact };
};

const mirrorsOf = ({ a }: Pair, owner = ADA) =>
    createContactMirrors({
        root: join(a.root, "workspace"),
        store: fileMirrorStore(join(a.root, "history")),
        contacts: () => a.s2s.contacts,
        call: a.s2s.calls.client.call,
        trash: createWorkspaceTrash(join(a.root, "trash")).put,
        ownerEmail: async () => owner,
        now: Date.now,
        logger: quiet,
        changed: () => undefined,
    });

describe("a sandbox's shared folders", () => {
    test("are mirrored, read and searched up to the grant's line, and changed by call against what they hold", async () => {
        const pairing = await sandboxes();
        const { a, shared, mirrored, audits } = pairing;
        const { row } = await pair(pairing, { files: { folders: ["docs"], write: true } });
        expect(row.theirGrants?.files).toEqual({ folders: ["docs"], write: true });
        const mirrors = mirrorsOf(pairing);

        expect(await mirrors.sync(row.id)).toMatchObject({ state: "synced", dir: "refs/mirrors/b", files: 2 });
        const copy = join(mirrored, "refs", "mirrors", "b");
        expect(readFileSync(join(copy, "docs/handbook/a.md"), "utf8")).toBe("alpha handbook");
        expect(existsSync(join(copy, "docs/link.md"))).toBe(false);
        expect(existsSync(join(copy, "secret"))).toBe(false);

        const { call } = a.s2s.calls.client;
        expect(await call(row, "files.read", { reads: [{ path: "secret/x.md" }] })).toMatchObject({ ok: false, status: 403 });
        expect(await call(row, "files.read", { reads: [{ path: "docs/link.md" }] })).toMatchObject({ ok: false, status: 403, message: expect.stringContaining("outside the shared folders") });
        const found = await call(row, "files.search", { query: "alpha" });
        expect(found.ok ? found.value.groups.map((group) => group.path) : found).toEqual(["docs/handbook/a.md"]);

        const stale = await call(row, "files.write", { changes: [{ op: "replace", path: "docs/notes.md", base: sha("old"), data: Buffer.from("x").toString("base64") }] });
        expect(stale).toEqual({ ok: true, value: { written: false, conflicts: [{ path: "docs/notes.md", reason: "changed", sha256: sha("notes") }] } });
        const edited = await call(row, "files.write", { changes: [{ op: "edit", path: "docs/notes.md", edits: [{ old: "notes", new: "notes, edited" }] }], note: "a typo" });
        expect(edited).toEqual({ ok: true, value: { written: true, files: [{ path: "docs/notes.md", sha256: sha("notes, edited") }] } });
        expect(readFileSync(join(shared, "docs/notes.md"), "utf8")).toBe("notes, edited");
        expect(audits).toMatchObject([{ action: "files.write", target: "docs/notes.md", outcome: "ok", details: { note: "a typo" } }]);
        expect(await call(row, "files.write", { changes: [{ op: "create", path: "secret/y.md", data: "" }] })).toMatchObject({ ok: false, status: 403 });

        await mirrors.sync(row.id);
        expect(readFileSync(join(copy, "docs/notes.md"), "utf8")).toBe("notes, edited");
    });

    test("tell the mirror they moved, and it catches up on its own", async () => {
        const pairing = await sandboxes();
        const { a, b, shared, mirrored } = pairing;
        const { row } = await pair(pairing, { files: { folders: ["docs"], write: false } });
        const mirrors = mirrorsOf(pairing);
        a.s2s.kinds.register("files.changed", async ({ contact }) => (contact === undefined ? { refused: "not_contact", error: "" } : { stored: true, after: async () => mirrors.request(contact.id) }));
        await mirrors.sync(row.id);
        put(shared, "docs/new.md", "fresh");
        await createFilesHints({ contacts: b.s2s.contacts, outbox: b.s2s.outbox, logger: quiet }).changed(["docs/new.md"]);
        await b.s2s.outbox.drain();
        await until("the mirror holds the new file", () => existsSync(join(mirrored, "refs", "mirrors", "b", "docs/new.md")));
        // Read-only: a change by call is refused in words.
        expect(await a.s2s.calls.client.call(row, "files.write", { changes: [{ op: "create", path: "docs/x.md", data: "" }] })).toMatchObject({
            ok: false,
            status: 403,
            message: expect.stringContaining("not change them"),
        });
    });

    test("for a person reach only what that person's areas hold, stay off a sandbox they do not own, and go when withdrawn", async () => {
        const pairing = await sandboxes();
        const { b, mirrored } = pairing;
        const { row, theirs } = await pair(pairing, { files: { folders: ["docs"], write: true } }, ADA);
        const copy = join(mirrored, "refs", "mirrors", "b");

        expect(await mirrorsOf(pairing, "someone@else.test").sync(row.id)).toEqual({ state: "held-back", files: 0, bytes: 0 });
        expect(existsSync(copy)).toBe(false);

        const mirrors = mirrorsOf(pairing);
        expect(await mirrors.sync(row.id)).toMatchObject({ state: "synced", files: 1 });
        expect(existsSync(join(copy, "docs/handbook/a.md"))).toBe(true);
        expect(existsSync(join(copy, "docs/notes.md"))).toBe(false);

        await b.s2s.contacts.change(theirs, (held) => {
            const { files: _withdrawn, ...grants } = held.grants;
            return { ...held, grants };
        });
        expect(await mirrors.sync(row.id)).toMatchObject({ state: "refused", files: 0 });
        expect(existsSync(copy)).toBe(false);
    });
});

test("the document store reads existing encoded mirror files and keeps their format when updating them", async () => {
    const root = mkdtempSync(join(tmpdir(), "mirror-records-"));
    try {
        const contact = `old:${"a".repeat(64)}.peer`;
        const record: MirrorRecord = { contact, files: {}, status: { state: "held-back", files: 0, bytes: 0 } };
        const path = `s2s/mirrors/${encodeURIComponent(contact)}.json`;
        put(root, path, JSON.stringify(record));
        put(root, "s2s/mirrors/broken.json", "{");
        const store = fileMirrorStore(root);
        expect(await store.list()).toEqual([record]);

        const updated: MirrorRecord = { ...record, status: { ...record.status, state: "failed" } };
        await store.put(updated);
        expect(JSON.parse(readFileSync(join(root, path), "utf8"))).toEqual(updated);
        await store.remove(contact);
        expect(await store.list()).toEqual([]);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});

test("the mirror retries an unreachable share, and keeps no sweep before the grant or after withdrawal", async () => {
    jest.useFakeTimers();
    const row = unstubbed<ContactRow>("sharing contact", {
        id: "sharing-peer",
        name: "Sharing peer",
        state: "accepted",
        scope: { kind: "sandbox" },
        theirGrants: S2sGrantsSchema.parse({ files: { folders: ["docs"] } }),
    });
    let rows: ContactRow[] = [];
    const unreachable = { ok: false as const, status: 503, message: "unreachable" };
    const call = jest.fn(async () => unreachable);
    const mirrors = createContactMirrors({
        root: "/unused",
        store: { list: async () => [], put: async () => undefined, remove: async () => undefined },
        contacts: () => ({ list: async () => rows, get: async (id) => rows.find((contact) => contact.id === id) }),
        ownerEmail: async () => undefined,
        now: Date.now,
        call,
        trash: async () => undefined,
        logger: quiet,
        changed: () => undefined,
    });
    const stop = mirrors.start();
    try {
        await advanceTimersByTimeAsync(0);
        expect(jest.getTimerCount()).toBe(0);

        rows = [row];
        mirrors.reconcile();
        await advanceTimersByTimeAsync(1_000);
        expect(call).toHaveBeenCalledTimes(1);
        await advanceTimersByTimeAsync(10 * 60_000);
        expect(call).toHaveBeenCalledTimes(2);

        rows = [];
        mirrors.reconcile();
        await advanceTimersByTimeAsync(1_000);
        expect(mirrors.status(row.id)).toBeUndefined();
        expect(jest.getTimerCount()).toBe(0);

        const firstSync = Promise.withResolvers<typeof unreachable>();
        call.mockImplementationOnce(() => firstSync.promise);
        rows = [row];
        mirrors.reconcile();
        await advanceTimersByTimeAsync(1_000);
        expect(call).toHaveBeenCalledTimes(3);

        rows = [];
        mirrors.reconcile();
        await advanceTimersByTimeAsync(1_000);
        firstSync.resolve(unreachable);
        await advanceTimersByTimeAsync(0);
        expect(mirrors.status(row.id)).toBeUndefined();
        expect(jest.getTimerCount()).toBe(0);
    } finally {
        stop();
        jest.useRealTimers();
    }
});
