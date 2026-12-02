import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gitInit } from "@intentic/base/git";
import { bornIfEmpty, isEmptyUnborn } from "./first-commit.js";

// Real git: what a clone of an empty remote leaves behind, and whether the commit given to it pushes as the remote's
// first, is git's own behaviour, which no stub stands in for.

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const base = async (): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), "first-commit-"));
    tempDirs.push(dir);
    return dir;
};

test("a clone of an empty remote is given an empty first commit on the remote's branch, which pushes as its first", async () => {
    const dir = await base();
    const remote = join(dir, "remote.git");
    await exec("git", ["init", "-q", "--bare", "--initial-branch=trunk", remote]);
    const clone = join(dir, "work", "app");
    await mkdir(join(dir, "work"), { recursive: true });
    await mkdir(join(dir, "history"), { recursive: true });
    await exec("git", ["clone", "-q", "--separate-git-dir", join(dir, "history", "app"), remote, clone]);

    expect(await isEmptyUnborn(clone)).toBe(true);
    expect(await bornIfEmpty(clone, "app")).toBe(true);

    expect(await git(clone, "branch", "--show-current")).toBe("trunk");
    expect(await git(clone, "log", "--format=%s|%an", "HEAD")).toBe("Start app|intentic");
    expect(await git(clone, "ls-tree", "HEAD")).toBe("");
    expect(await git(clone, "status", "--porcelain")).toBe("");
    // Asked again, a repo with a commit is left alone.
    expect(await bornIfEmpty(clone, "app")).toBe(false);
    await git(clone, "push", "-q", "origin", "trunk");
    expect(await git(remote, "log", "--format=%s", "trunk")).toBe("Start app");
});

test("a repo with files, or with something staged, is not committed for the owner", async () => {
    const dir = await base();
    const withFiles = join(dir, "with-files");
    await gitInit(withFiles);
    await writeFile(join(withFiles, "draft.txt"), "draft\n");
    expect(await isEmptyUnborn(withFiles)).toBe(false);
    expect(await bornIfEmpty(withFiles, "with-files")).toBe(false);
    await expect(git(withFiles, "rev-parse", "-q", "--verify", "HEAD")).rejects.toThrow();

    // Staged, then the file deleted: the folder is empty, so it is born, and the staged entry stays staged rather than
    // being swept into the commit.
    await git(withFiles, "add", "draft.txt");
    await rm(join(withFiles, "draft.txt"));
    expect(await bornIfEmpty(withFiles, "with-files")).toBe(true);
    expect(await git(withFiles, "ls-tree", "HEAD")).toBe("");
    expect(await git(withFiles, "diff", "--cached", "--name-only")).toBe("draft.txt");
});

test("a folder that is gone is no repo to give a commit", async () => {
    expect(await bornIfEmpty(join(await base(), "missing"), "missing")).toBe(false);
});
