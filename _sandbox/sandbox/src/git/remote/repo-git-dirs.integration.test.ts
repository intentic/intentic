import { chmod, lstat, mkdir, readdir, readFile, realpath, rename } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { repoGitDir } from "../../workspace/layout/git-layout.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { newRepo, sh, silentLogger, tempDir, write } from "../git.testing.js";
import { convergeJoinedRepo, ensureRepoGitDirs } from "./repo-git-dirs.js";

// Against real git: what it resolves a pointer and a worktree to is the point.

// A workspace with one nested repo, an ordinary in-tree `.git`, and a history root beside it.
const workspace = async () => {
    const base = await tempDir();
    const [root, historyRoot] = [join(base, "work"), join(base, "history")];
    const repo = await newRepo(join(root, "app"));
    await mkdir(historyRoot);
    const head = await sh(repo, "rev-parse", "HEAD");
    const target = repoGitDir(historyRoot, "app");
    return {
        base,
        root,
        historyRoot,
        repo,
        target,
        ensure: (git?: GitRunner) => ensureRepoGitDirs(workspacePaths(root), historyRoot, silentLogger, git),
        // The repo reads as it did, its git dir on the history root and nothing set aside.
        moved: async () => {
            expect(await readFile(join(repo, ".git"), "utf8")).toBe(`gitdir: ${target}\n`);
            expect([await sh(repo, "rev-parse", "HEAD"), await sh(repo, "status", "--porcelain")]).toEqual([head, ""]);
            expect((await readdir(repo)).toSorted()).toEqual([".git", "readme.md"]);
        },
    };
};

test("an in-tree git dir moves onto the history volume, its worktrees with it, and a second boot changes nothing", async () => {
    const w = await workspace();
    const worktree = join(w.base, "wt");
    await sh(w.repo, "worktree", "add", "-q", "-b", "agent/x", worktree);
    await w.ensure();
    await w.moved();
    expect(await sh(w.repo, "rev-parse", "--show-toplevel")).toBe(await realpath(w.repo));
    expect(await sh(worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("agent/x");
    expect(await sh(worktree, "rev-parse", "--absolute-git-dir")).toBe(join(w.target, "worktrees", "wt"));
    await w.ensure();
    await w.moved();
});

test("a target another checkout still uses leaves both git dirs as they are; one an earlier folder left behind goes to the trash", async () => {
    const w = await workspace();
    await mkdir(join(w.target, "refs"), { recursive: true });
    // A copy of an earlier "app" whose pointer still leads to that name.
    await write(join(w.root, "app-copy"), { ".git": `gitdir: ${w.target}\n` });
    await w.ensure();
    expect((await lstat(join(w.repo, ".git"))).isDirectory()).toBe(true);
    expect(await readdir(w.target)).toEqual(["refs"]);

    await write(join(w.root, "app-copy"), { ".git": undefined });
    await w.ensure();
    await w.moved();
    expect(await readdir(join(w.historyRoot, "trash"))).toEqual([expect.stringMatching(/^app-/)]);
});

// The steady state every boot repeats, for every repository of the workspace while the data routes are held.
test("a converged repo costs one git process, and a setting changed since is put back whichever it is", async () => {
    const w = await workspace();
    await w.ensure();
    const ran: (readonly string[])[] = [];
    await w.ensure((dir, args, env) => {
        ran.push(args);
        return defaultGit(dir, args, env);
    });
    expect(ran).toHaveLength(1);

    const settings: [string, string, string | undefined][] = [
        ["core.fileMode", "true", "false"],
        ["gc.worktreePruneExpire", "now", "never"],
        ["core.fsync", "none", "all"],
        ["core.fsyncMethod", "fsync", "batch"],
        ["core.worktree", w.repo, undefined],
        // As a repo cloned `--bare` and later given a checkout says of itself.
        ["core.bare", "true", "false"],
    ];
    for (const [key, changed] of settings) {
        await sh(w.repo, "config", "--local", key, changed);
    }
    await w.ensure();
    const kept = await sh(w.repo, "config", "--local", "--list");
    for (const [key, , value] of settings) {
        expect(new RegExp(`^${key}=(.*)$`, "im").exec(kept)?.[1]).toBe(value);
    }
    // A synced executable bit reads as no edit to a terminal's git.
    await chmod(join(w.repo, "readme.md"), 0o755);
    await w.moved();
});

// The daemon's runtime door: a repo cloned after boot, moved before a conversation's first checkout links to it.
test("a repo that joined after boot is moved off the workspace root and its config converged", async () => {
    const w = await workspace();
    await convergeJoinedRepo(workspacePaths(w.root), w.historyRoot, silentLogger, "app");
    await w.moved();
    expect(await sh(w.repo, "config", "--local", "--get", "core.fileMode")).toBe("false");
});

test("a relocation cut short is undone and completed by the next pass, or only loses its aside once the copy is in place", async () => {
    const w = await workspace();
    // A daemon killed mid-move: the original set aside, a pointer to a dir not yet renamed into place.
    await rename(join(w.repo, ".git"), join(w.repo, ".git-relocating"));
    await write(w.repo, { ".git": `gitdir: ${w.target}\n` });
    await w.ensure();
    await w.moved();
    await mkdir(join(w.repo, ".git-relocating", "refs"), { recursive: true });
    await w.ensure();
    await w.moved();
    expect(await readdir(w.repo)).not.toContain(".git-relocating");
});
