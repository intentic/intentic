import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createLogger } from "../../logger.js";
import { repoGitDir } from "../../workspace/layout/git-layout.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { remadeSubject, restoreLostGitDirs } from "./lost-git-dirs.js";

// Runs against real git: what it says of a pointer that leads nowhere is the whole subject here.

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

// A cloud machine's layout: both roots are links onto its volume, so git writes the resolved /data path in the pointer.
const cloud = async () => {
    const base = await mkdtemp(join(tmpdir(), "intentic-lost-gits-"));
    tempDirs.push(base);
    const root = join(base, "work");
    const historyRoot = join(base, "history");
    await mkdir(join(base, "data", "work", "site"), { recursive: true });
    await mkdir(join(base, "data", "history", "gits"), { recursive: true });
    await symlink(join(base, "data", "work"), root);
    await symlink(join(base, "data", "history"), historyRoot);
    const site = join(root, "site");
    await writeFile(join(site, "index.html"), "v1\n");
    await git(site, "init", "-q", "--initial-branch=main", "--separate-git-dir", repoGitDir(historyRoot, "site"));
    await git(site, "add", "-A");
    await git(site, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "chore: starter site");
    return { root, historyRoot, site, restore: () => restoreLostGitDirs(workspacePaths(root), historyRoot, logger) };
};

test("a git dir the reaper put in the trash comes back with its history", async () => {
    const { historyRoot, site, restore } = await cloud();
    await mkdir(join(historyRoot, "trash"));
    await rename(repoGitDir(historyRoot, "site"), join(historyRoot, "trash", `site-${Date.now()}`));
    await expect(git(site, "status")).rejects.toThrow(/not a git repository/);

    await restore();

    expect(await git(site, "log", "--format=%s")).toBe("chore: starter site");
    expect(await readdir(join(historyRoot, "trash"))).toEqual([]);
});

test("a git dir gone for good is made again from the files, with a first commit and no dependency folder in it", async () => {
    const { historyRoot, site, restore } = await cloud();
    await rm(repoGitDir(historyRoot, "site"), { recursive: true });
    await mkdir(join(site, "node_modules", "left-pad"), { recursive: true });
    await writeFile(join(site, "node_modules", "left-pad", "index.js"), "//\n");

    await restore();

    expect(await git(site, "log", "--format=%s")).toBe(remadeSubject("site"));
    expect(await git(site, "branch", "--show-current")).toBe("main");
    expect(await git(site, "ls-files")).toBe("index.html");
    expect(await git(site, "status", "--porcelain")).toBe("");
});

test("a repository whose git dir is there is left exactly as it is", async () => {
    const { site, restore } = await cloud();
    const before = [await readFile(join(site, ".git"), "utf8"), await git(site, "rev-parse", "HEAD")];
    await restore();
    expect([await readFile(join(site, ".git"), "utf8"), await git(site, "rev-parse", "HEAD")]).toEqual(before);
});

test("a linked worktree whose repository is gone is not made a repository of its own", async () => {
    const { root, historyRoot, site, restore } = await cloud();
    await git(site, "worktree", "add", "-q", "-b", "next", join(root, "site-next"));
    await rm(repoGitDir(historyRoot, "site"), { recursive: true });

    await restore();

    expect(await git(site, "log", "--format=%s")).toBe(remadeSubject("site"));
    await expect(git(join(root, "site-next"), "status")).rejects.toThrow(/not a git repository/);
});
