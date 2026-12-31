import { closeSync, existsSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { queueOnFile } from "@intentic/base/fs";
import { generateKeySet, signIdentity } from "@intentic/sandbox-contract/s2s";
import { S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { type ContactRow, fileContactsStore, s2sContactsDocument } from "./contacts-store.js";
import { fileWakeSecrets, s2sSecretsDocument } from "./s2s-secrets.js";

// REMOVING A CONTACT ON A BUSY DISK: it is out from the call on, not from the flush; and a contact that gave no wake
// secret costs no second write. The disk is held by holding the file's own write queue.

let root = "";
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "contacts-store-"));
});
afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

const HOST = "far.example.com";
const FAR: ContactRow = {
    id: "c-far",
    address: HOST,
    document: signIdentity({ sandbox: "far", name: "far", host: HOST, domains: [], issuedAt: 1 }, generateKeySet()),
    scope: { kind: "sandbox" },
    state: "accepted",
    grants: S2sGrantsSchema.parse({}),
    notices: [],
    origin: "request",
    createdAt: 1,
    updatedAt: 1,
};

const heldDisk = (path: string) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    void queueOnFile(path, () => promise);
    return resolve;
};

test("a contact being removed is read by nobody while the disk still has it", async () => {
    const path = join(root, s2sContactsDocument.path);
    const store = fileContactsStore(path);
    await store.put(FAR);
    await store.put({ ...FAR, id: "c-other", address: "other.example.com" });
    const release = heldDisk(path);
    const removing = store.remove(FAR.id);

    expect(await store.get(FAR.id)).toBeUndefined();
    expect(await store.find(HOST, { kind: "sandbox" })).toBeUndefined();
    expect((await store.list()).map((row) => row.id)).toEqual(["c-other"]);
    expect((await fileContactsStore(path).list()).map((row) => row.id)).toEqual([FAR.id, "c-other"]);

    release();
    expect((await removing)?.id).toBe(FAR.id);
    expect((await fileContactsStore(path).list()).map((row) => row.id)).toEqual(["c-other"]);
});

test("a removal that could not be written gives the contact back", async () => {
    const written = join(root, s2sContactsDocument.path);
    await fileContactsStore(written).put(FAR);
    // Reads, and cannot be replaced: the copy a write goes to first is made beside the file, and nothing can be made there.
    const opened = openSync(written, "r");
    const path = `/proc/self/fd/${String(opened)}`;
    const store = fileContactsStore(path);
    const release = heldDisk(path);
    const removing = store.remove(FAR.id);
    expect(await store.get(FAR.id)).toBeUndefined();

    release();
    await expect(removing).rejects.toThrow("ENOENT");
    expect((await store.get(FAR.id))?.id).toBe(FAR.id);
    closeSync(opened);
});

test("forgetting the wake secret of a contact that gave none writes nothing", async () => {
    const path = join(root, s2sSecretsDocument.path);
    const secrets = fileWakeSecrets(path);
    await secrets.setTheirs("c-far", undefined);
    expect(existsSync(path)).toBe(false);

    await secrets.setTheirs("c-far", "w".repeat(43));
    expect(await secrets.theirs("c-far")).toBe("w".repeat(43));
    await secrets.setTheirs("c-far", undefined);
    expect(await secrets.theirs("c-far")).toBeUndefined();
});
