import { readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { diskTree } from "../../disk-tree.testing.js";
import { createWorkspaceTrash, freeRestoreTarget, TRASH_RETENTION_MS, TrashMissError } from "./workspace-trash.js";

const trashOf = (root: string) => {
    const dir = join(root, STATE_DIR, "local", "trash");
    const trash = createWorkspaceTrash(dir);
    return { dir, trash, restore: (id: string | undefined) => trash.restore(id ?? "", async (rel) => join(root, rel)) };
};

test("a trashed folder comes back to its own path once, and a slot whose record is torn is a miss", async () => {
    const root = await diskTree({ "a/b/note.md": "hello", "other.md": "x" });
    const { dir, trash, restore } = trashOf(root);
    const id = await trash.put(join(root, "a"), "a");
    expect((await readdir(root)).toSorted()).toEqual([STATE_DIR, "other.md"]);
    expect(await restore(id)).toBe(join(root, "a"));
    expect(await readFile(join(root, "a/b/note.md"), "utf8")).toBe("hello");
    // The slot goes with the restore.
    expect(await readdir(dir)).toEqual([]);
    await expect(restore(id)).rejects.toBeInstanceOf(TrashMissError);

    const torn = await trash.put(join(root, "other.md"), "other.md");
    await writeFile(join(dir, torn!, "origin.json"), '{"path":"oth');
    await expect(restore(torn)).rejects.toBeInstanceOf(TrashMissError);
});

test("a taken name restores beside itself, keeping a file's extension last", async () => {
    const root = await diskTree({ "report.pdf": "", "report (restored).pdf": "", "notes.md": "", ".env": "", "v1.2/": "" });
    const target = async (name: string, isDir: boolean): Promise<string> => (await freeRestoreTarget(join(root, name), isDir)).slice(root.length + 1);
    expect(await target("free.txt", false)).toBe("free.txt");
    expect(await target("notes.md", false)).toBe("notes (restored).md");
    expect(await target("report.pdf", false)).toBe("report (restored 2).pdf");
    expect(await target(".env", false)).toBe(".env (restored)");
    expect(await target("v1.2", true)).toBe("v1.2 (restored)");
});

test("the sweep drops only what outlived the retention", async () => {
    const root = await diskTree({ "old.txt": "", "new.txt": "" });
    const { dir, trash } = trashOf(root);
    const old = await trash.put(join(root, "old.txt"), "old.txt");
    const fresh = await trash.put(join(root, "new.txt"), "new.txt");
    const past = new Date(Date.now() - TRASH_RETENTION_MS - 60_000);
    await utimes(join(dir, old!), past, past);
    await trash.sweep(Date.now());
    expect(await readdir(dir)).toEqual([fresh!]);
});
