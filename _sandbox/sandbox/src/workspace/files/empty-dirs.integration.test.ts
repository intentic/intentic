import { STATE_DIR } from "@intentic/constants";
import { diskTree } from "../disk-tree.testing.js";
import { scanBarrenDirs } from "./empty-dirs.js";
import { walkWorkspaceTree } from "./workspace-tree.js";

// The folders the explorer offers to delete: a wrong one here is a folder deleted with something in it.

test.each([
    ["an empty folder and every folder above it that holds nothing else", { "web/demo/assets/": "", "README.md": "#" }, ["web", "web/demo", "web/demo/assets"]],
    ["a pocket under a folder full of files", { "repo/src/old/deep/": "", "repo/src/tree.ts": "x" }, ["repo/src/old", "repo/src/old/deep"]],
    ["nothing for a file, however small and deep", { "a/b/c/.gitkeep": "" }, []],
    ["nothing in ignored territory, nor the folder holding it", { "a/node_modules/dep/empty/": "", "b/out/": "", "b/.gitignore": "out/\n" }, []],
    ["never a locked folder, nor one as emptiness above it", { [`${STATE_DIR}/secrets/auth/`]: "" }, []],
    ["only the empty branches inside the folders the locked ones sit in", { [`${STATE_DIR}/local/cache/old/`]: "" }, [`${STATE_DIR}/local/cache`, `${STATE_DIR}/local/cache/old`]],
    ["nothing for a symlink: deleting one removes the link, not what it points at", { "skills/linked": { link: "../src" }, "src/app.ts": "x" }, []],
] as const)("a scan answers %s", async (_what, entries, barren) => {
    expect(await scanBarrenDirs(await diskTree(entries))).toEqual([...barren]);
});

test("a scan past its cap calls the unfinished folder unknown, never empty", async () => {
    expect(await scanBarrenDirs(await diskTree({ "a/b/c/": "" }), { maxDirs: 1 })).toEqual([]);
});

test("the walk reports empty folders its own entry budget never reached", async () => {
    const root = await diskTree({ "repo/src/gone/": "", "repo/one.ts": "x", "repo/two.ts": "x" });
    const { tree, barren } = await walkWorkspaceTree(root, { maxEntries: 1 });
    expect(tree).toEqual([expect.not.objectContaining({ children: expect.anything() })]);
    expect(barren).toEqual(["repo/src", "repo/src/gone"]);
});
