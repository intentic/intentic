import { mkdir, readdir, rename, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { repoGitDir } from "../../workspace/layout/git-layout.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { newRepo, sh, silentLogger, tempDir, write } from "../git.testing.js";
import { restoreLostGitDirs } from "./lost-git-dirs.js";

// A cloud machine's layout: both roots are links onto its volume, so git writes the resolved /data path in the pointer.
const cloud = async () => {
    const base = await tempDir();
    await mkdir(join(base, "data", "work"), { recursive: true });
    await mkdir(join(base, "data", "history", "gits"), { recursive: true });
    const [root, historyRoot] = [join(base, "work"), join(base, "history")];
    await symlink(join(base, "data", "work"), root);
    await symlink(join(base, "data", "history"), historyRoot);
    const gitDir = repoGitDir(historyRoot, "site");
    const site = await newRepo(join(root, "site"), { "index.html": "v1\n" }, gitDir);
    return { root, historyRoot, gitDir, site, restore: () => restoreLostGitDirs(workspacePaths(root), historyRoot, silentLogger) };
};

const REMADE = "site as it stood when its earlier history was lost";

test("a git dir the reaper put in the trash comes back with its history, and one that is there is left as it is", async () => {
    const { historyRoot, gitDir, site, restore } = await cloud();
    const head = await sh(site, "rev-parse", "HEAD");
    await mkdir(join(historyRoot, "trash"));
    await rename(gitDir, join(historyRoot, "trash", `site-${Date.now()}`));
    await expect(sh(site, "status")).rejects.toThrow(/not a git repository/);
    await restore();
    expect([await sh(site, "rev-parse", "HEAD"), await readdir(join(historyRoot, "trash"))]).toEqual([head, []]);
    await restore();
    expect(await sh(site, "rev-parse", "HEAD")).toBe(head);
});

test("a git dir gone for good is made again from the files, without its dependency folder; its linked worktree is not made a repository", async () => {
    const { root, gitDir, site, restore } = await cloud();
    await sh(site, "worktree", "add", "-q", "-b", "next", join(root, "site-next"));
    await rm(gitDir, { recursive: true });
    await write(site, { "node_modules/left-pad/index.js": "//\n" });
    await restore();
    expect(await sh(site, "log", "--format=%s|%D")).toBe(`${REMADE}|HEAD -> main`);
    expect([await sh(site, "ls-files"), await sh(site, "status", "--porcelain")]).toEqual(["index.html", ""]);
    await expect(sh(join(root, "site-next"), "status")).rejects.toThrow(/not a git repository/);
});
