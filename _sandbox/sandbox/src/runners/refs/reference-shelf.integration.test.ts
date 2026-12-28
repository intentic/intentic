import { mkdir, mkdtemp, open, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REFERENCE_SHELF_FILE_MAX_BYTES } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { createReferenceShelfDoor, referenceShelfNames, takeReferenceGroup } from "./reference-shelf.js";

/* What a runner lists of its reference shelf, and how one entry of it lands at home: an entry is brought whole or not at
   all, and one too large to travel never holds back the rest. */

let root = "";
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "reference-shelf-"));
});
afterEach(async () => await rm(root, { recursive: true, force: true }));

const put = async (path: string, text: string): Promise<void> => {
    await mkdir(join(root, "refs", path, ".."), { recursive: true });
    await writeFile(join(root, "refs", path), text);
};
// A file of the size and none of the bytes.
const sparse = async (path: string, size: number): Promise<void> => {
    await put(path, "");
    const handle = await open(join(root, "refs", path), "r+");
    await handle.truncate(size);
    await handle.close();
};

test("an entry holding a file over the limit is named whole, and the others are still listed", async () => {
    await put("big/readme.txt", "half of it is of no use");
    await sparse("big/model.bin", REFERENCE_SHELF_FILE_MAX_BYTES + 1);
    await put("small/readme.txt", "small");
    const listed = await createReferenceShelfDoor(root).listReferenceShelf({});
    expect(listed.entries.map(({ path }) => path)).toEqual(["small/readme.txt"]);
    expect(listed.skipped).toEqual(["big"]);
});

test("names the parent already holds are not read at all", async () => {
    await sparse("held/model.bin", REFERENCE_SHELF_FILE_MAX_BYTES + 1);
    await put("new/readme.txt", "new");
    expect(await createReferenceShelfDoor(root).listReferenceShelf({ except: ["held"] })).toMatchObject({ entries: [{ path: "new/readme.txt" }], skipped: [] });
});

test("a link that leaves the shelf is named, one that stays inside it is listed", async () => {
    await put("lib/readme.txt", "lib");
    await symlink("readme.txt", join(root, "refs", "lib", "inside"));
    await symlink("/etc/hostname", join(root, "refs", "lib", "outside"));
    const listed = await createReferenceShelfDoor(root).listReferenceShelf({});
    expect(listed.entries.map(({ path }) => path)).toEqual(["lib/inside", "lib/readme.txt"]);
    expect(listed.skipped).toEqual(["lib/outside"]);
});

test("a sandbox with no shelf lists nothing", async () => {
    expect(await createReferenceShelfDoor(root).listReferenceShelf({})).toEqual({ entries: [], skipped: [] });
    expect(await referenceShelfNames(root)).toEqual([]);
});

test("an entry made here while it was being copied is kept, and the copy leaves nothing behind", async () => {
    await mkdir(join(root, "refs"));
    const door = createReferenceShelfDoor(root);
    const taking = takeReferenceGroup(root, "lib", async (staged) => {
        await door.writeReferenceShelfLink({ path: `${staged}/inside`, target: "readme.txt", expected: null });
        await put("lib/mine.txt", "mine");
    });
    await expect(taking).rejects.toThrow(/refs\/lib/);
    expect(await readdir(join(root, "refs"))).toEqual(["lib"]);
    expect(await readdir(join(root, "refs", "lib"))).toEqual(["mine.txt"]);
});
