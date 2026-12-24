import { join } from "node:path";
import { diskTree } from "../disk-tree.testing.js";
import { computeUploadSkip } from "./workspace-diff.js";
import { setWorkspaceMtime } from "./workspace-files.js";

const MTIME = 1_700_000_000_000;

test("a dropped file is skipped only when one of the same size and the same whole second is already there", async () => {
    const root = await diskTree({ "same.txt": "hello", ".env": "hello" });
    await Promise.all(["same.txt", ".env"].map((name) => setWorkspaceMtime(join(root, name), MTIME)));
    const skipped = (path: string, size: number, mtime: number) => computeUploadSkip(root, [{ path, size, mtime }]);
    expect(await skipped("same.txt", 5, MTIME)).toEqual(["same.txt"]);
    expect(await skipped(".env", 5, MTIME + 500)).toEqual([".env"]);
    expect(await skipped("same.txt", 6, MTIME)).toEqual([]);
    expect(await skipped("same.txt", 5, MTIME + 2_000)).toEqual([]);
    expect(await skipped("missing.txt", 5, MTIME)).toEqual([]);
    expect(await skipped("../escape.txt", 5, MTIME)).toEqual([]);
});
