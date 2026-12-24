import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { pack } from "tar-stream";
import { STATE_DIR } from "@intentic/constants";
import { diskTree } from "../../disk-tree.testing.js";
import { UploadTooLargeError } from "../workspace-files-upload.js";
import { extractTarToWorkspace, PathEscapeError } from "./workspace-archive.js";

const MTIME = new Date(1_700_000_000_000);

// A tar of `entries` in order, a name ending in "/" being a folder, extracted under `root`.
const extract = async (root: string, entries: readonly (readonly [string, string])[], limit?: number): Promise<void> => {
    const tar = pack();
    for (const [name, content] of entries) {
        tar.entry(name.endsWith("/") ? { name, type: "directory" } : { name, mtime: MTIME }, content);
    }
    tar.finalize();
    const chunks = await Array.fromAsync(tar as AsyncIterable<Uint8Array>);
    await extractTarToWorkspace(root, new Blob(chunks.map((chunk) => new Uint8Array(chunk))).stream(), limit);
};
const read = (root: string, path: string): Promise<string> => readFile(join(root, path), "utf8");

test("a dropped tree lands whole, .env and a repo's own .git included, with each file's own time", async () => {
    const root = await diskTree({});
    // `tar -cf x.tar .` writes the archive's own root first; it is /work, already there, not an escape.
    await extract(root, [["./", ""], ["./a/b/c.txt", "hi"], [".env", "SECRET"], ["app/.git/config", "x"], ["empty/", ""]]);
    expect([await read(root, "a/b/c.txt"), await read(root, ".env"), await read(root, "app/.git/config")]).toEqual(["hi", "SECRET", "x"]);
    expect((await stat(join(root, "empty"))).isDirectory()).toBe(true);
    // What the re-upload's size and time comparison reads (workspace-diff.ts).
    expect((await stat(join(root, "a/b/c.txt"))).mtimeMs).toBe(MTIME.getTime());
});

test.each(["../evil.txt", "/tmp/evil.txt", "a/../../evil.txt", "away/planted.sh"])("an entry that leads out of the workspace ends the upload: %s", async (name) => {
    const outside = await diskTree({});
    const root = await diskTree({ away: { link: outside } });
    await expect(extract(root, [[name, "no"]])).rejects.toBeInstanceOf(PathEscapeError);
    expect(await readdir(outside)).toEqual([]);
});

test.each([
    // What dropping a repo's CONTENTS (rather than its folder) at the root produces: /work's .git is the pointer to the
    // shadow history repo.
    ["the workspace root's own .git", [[".git/config", "stolen"], [".git/objects/ab/cdef", "obj"]], ".git"],
    ["the control plane, through a link into it", [["notes/k/acc.json", "planted"]], `${STATE_DIR}/secrets/auth/acc.json`],
    // A symlink alias can duplicate a directory as a file entry (Chrome follows symlinks; the packer can't flag it), in
    // either order: whichever landed first stays, and the other is skipped.
    ["a file over a folder already landed", [["d/x.txt", "1"], ["d", "collision"]], undefined],
    ["a file under a file already landed", [["f", "file"], ["f/x.txt", "1"]], undefined],
] as const)("an entry for %s is skipped, and the rest still lands", async (_what, entries, refused) => {
    const root = await diskTree({ [`${STATE_DIR}/secrets/auth/`]: "", "notes/k": { link: `../${STATE_DIR}/secrets/auth` } });
    await extract(root, [...entries, ["keep.txt", "ok"]]);
    expect(await read(root, "keep.txt")).toBe("ok");
    if (refused === undefined) {
        const [path, content] = entries[0];
        expect(await read(root, path)).toBe(content);
    } else {
        expect(existsSync(join(root, refused))).toBe(false);
    }
});

test("one byte budget covers the whole archive", async () => {
    const big = "x".repeat(1024);
    await expect(extract(await diskTree({}), [["a.txt", big], ["b.txt", big]], 1500)).rejects.toBeInstanceOf(UploadTooLargeError);
});
