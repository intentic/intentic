import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { repoGitDir } from "../../workspace/layout/git-layout.js";
import { createLogger } from "../../logger.js";
import { workspacePaths } from "../../workspace/workspace.js";
import { convergeJoinedRepo, ensureRepoGitDirs } from "./repo-git-dirs.js";

// Runs against real git: asserts what git itself resolves a pointer and worktree to, which no stub can stand in for.

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]): Promise<string> => (await exec("git", ["-C", cwd, ...args])).stdout.trim();
const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

// Workspace root with one nested repo (ordinary in-tree .git) and a history root beside it.
const workspace = async (): Promise<{ root: string; historyRoot: string; repo: string }> => {
    const base = await mkdtemp(join(tmpdir(), "gitdirs-"));
    tempDirs.push(base);
    const root = join(base, "work");
    const historyRoot = join(base, "history");
    const repo = join(root, "app");
    await mkdir(repo, { recursive: true });
    await mkdir(historyRoot, { recursive: true });
    await git(repo, "init", "-q", "-b", "main");
    await git(repo, "config", "user.email", "t@example.com");
    await git(repo, "config", "user.name", "t");
    await writeFile(join(repo, "file.txt"), "one\n");
    await git(repo, "add", "-A");
    await git(repo, "commit", "-q", "-m", "first");
    return { root, historyRoot, repo };
};

test("an in-tree git dir moves onto the history volume and leaves a working pointer", async () => {
    const { root, historyRoot, repo } = await workspace();
    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);

    const target = repoGitDir(historyRoot, "app");
    expect((await lstat(target)).isDirectory()).toBe(true);
    expect((await lstat(join(repo, ".git"))).isFile()).toBe(true);
    expect(await readFile(join(repo, ".git"), "utf8")).toBe(`gitdir: ${target}\n`);
    expect(await git(repo, "rev-parse", "--absolute-git-dir")).toBe(target);
    expect(await git(repo, "log", "--format=%s", "-1")).toBe("first");
    expect(await git(repo, "rev-parse", "--is-bare-repository")).toBe("false");
});

test("an attached worktree survives the move and keeps its own branch", async () => {
    const { root, historyRoot, repo } = await workspace();
    const worktree = join(root, "..", "wt");
    await git(repo, "worktree", "add", "-q", "-b", "agent/x", worktree, "HEAD");

    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);

    expect(await git(worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("agent/x");
    expect(await git(worktree, "status", "--porcelain")).toBe("");
    expect(await git(worktree, "rev-parse", "--absolute-git-dir")).toBe(join(repoGitDir(historyRoot, "app"), "worktrees", "wt"));
});

test("a repo already pointing out of tree is left exactly as it is", async () => {
    const { root, historyRoot, repo } = await workspace();
    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);
    const pointer = await readFile(join(repo, ".git"), "utf8");

    // Second call must be a no-op: this is the steady state every boot repeats.
    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);
    expect(await readFile(join(repo, ".git"), "utf8")).toBe(pointer);
    expect(await git(repo, "log", "--format=%s", "-1")).toBe("first");
});

test("the relocated repo pins no working tree, so its path means the caller's tree and not one written down", async () => {
    const { root, historyRoot, repo } = await workspace();
    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);

    await expect(git(repo, "config", "--get", "core.worktree")).rejects.toThrow();
    expect(await git(repo, "rev-parse", "--show-toplevel")).toBe(await realpath(repo));
});

test("a repo converged by an earlier boot still loses a worktree pin left behind by that boot", async () => {
    const { root, historyRoot, repo } = await workspace();
    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);
    // Simulates a stale worktree pin left by an earlier boot's convergence.
    await git(repo, "config", "core.worktree", repo);

    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);

    await expect(git(repo, "config", "--get", "core.worktree")).rejects.toThrow();
});

test("a git dir that calls itself bare gets its main checkout back", async () => {
    const { root, historyRoot, repo } = await workspace();
    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);
    // Simulates a repo cloned `--bare` and later given a checkout.
    await git(repo, "config", "core.bare", "true");
    await expect(git(repo, "status", "--porcelain")).rejects.toThrow(/must be run in a work tree/);

    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);

    expect(await git(repo, "config", "--get", "core.bare")).toBe("false");
    expect(await git(repo, "status", "--porcelain")).toBe("");
});

test("a target another checkout still uses leaves the repo working rather than clobbering either git dir", async () => {
    const { root, historyRoot, repo } = await workspace();
    const held = repoGitDir(historyRoot, "app");
    await mkdir(join(held, "refs"), { recursive: true });
    // A copy of an earlier "app" whose pointer still leads to that name.
    await mkdir(join(root, "app-copy"), { recursive: true });
    await writeFile(join(root, "app-copy", ".git"), `gitdir: ${held}\n`);

    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);

    expect((await lstat(join(repo, ".git"))).isDirectory()).toBe(true);
    expect(await git(repo, "log", "--format=%s", "-1")).toBe("first");
    expect((await lstat(join(held, "refs"))).isDirectory()).toBe(true);
});

test("a target an earlier folder of that name left behind goes to the trash, and the repo moves in", async () => {
    const { root, historyRoot, repo } = await workspace();
    // The folder was deleted and cloned again before the history cycle reaped its git dir.
    await mkdir(join(repoGitDir(historyRoot, "app"), "refs"), { recursive: true });

    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);

    expect(await readFile(join(repo, ".git"), "utf8")).toBe(`gitdir: ${repoGitDir(historyRoot, "app")}\n`);
    expect(await git(repo, "log", "--format=%s", "-1")).toBe("first");
    expect((await readdir(join(historyRoot, "trash"))).some((entry) => entry.startsWith("app-"))).toBe(true);
});

test("a synced executable bit reads as no edit to a terminal's git, as it already does to the daemon's", async () => {
    const { root, historyRoot, repo } = await workspace();
    await git(repo, "config", "core.fileMode", "true");
    await chmod(join(repo, "file.txt"), 0o755);
    expect(await git(repo, "status", "--porcelain")).toBe("M file.txt");

    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);

    expect(await git(repo, "config", "--local", "--get", "core.fileMode")).toBe("false");
    expect(await git(repo, "status", "--porcelain")).toBe("");
});

// A terminal's git never sees the daemon's `-c` flags, so the sync has to be in the repo's own config to cover it.
test("every repo's own config syncs objects, refs and the index before git reports a write done", async () => {
    const { root, historyRoot, repo } = await workspace();

    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);

    expect(await git(repo, "config", "--local", "--get", "core.fsync")).toBe("all");
    expect(await git(repo, "config", "--local", "--get", "core.fsyncMethod")).toBe("batch");
});

// The steady state every boot repeats, for every repository of the workspace while the data routes are held.
test("a converged repo costs one git process, and a setting changed since is put back whichever it is", async () => {
    const { root, historyRoot, repo } = await workspace();
    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);
    const ran: (readonly string[])[] = [];
    const counted: GitRunner = (dir, args, env) => {
        ran.push(args);
        return defaultGit(dir, args, env);
    };

    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger, counted);
    expect(ran).toHaveLength(1);

    for (const [key, changed, kept] of [
        ["core.fileMode", "true", "false"],
        ["gc.worktreePruneExpire", "now", "never"],
        ["core.fsync", "none", "all"],
        ["core.fsyncMethod", "fsync", "batch"],
    ] as const) {
        await git(repo, "config", "--local", key, changed);
        await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger, counted);
        expect(await git(repo, "config", "--local", "--get", key)).toBe(kept);
    }
});

// The daemon's runtime door: a repo cloned after boot, moved before a conversation's first checkout links to it.
test("a repo that joined after boot is moved off the workspace root, and one already moved costs nothing", async () => {
    const { root, historyRoot, repo } = await workspace();

    await convergeJoinedRepo(workspacePaths(root), historyRoot, logger, "app");

    const target = repoGitDir(historyRoot, "app");
    expect(await readFile(join(repo, ".git"), "utf8")).toBe(`gitdir: ${target}\n`);
    expect(await git(repo, "log", "--format=%s", "-1")).toBe("first");
    expect(await git(repo, "config", "--local", "--get", "core.fileMode")).toBe("false");
    // Converged: nothing in the repo's config moves again, even a value the convergence would otherwise reset.
    await git(repo, "config", "core.fileMode", "true");
    await convergeJoinedRepo(workspacePaths(root), historyRoot, logger, "app");
    expect(await git(repo, "config", "--local", "--get", "core.fileMode")).toBe("true");
});

test("a relocation cut short after the pointer went in is undone, and the next pass completes it", async () => {
    const { root, historyRoot, repo } = await workspace();
    // The state a daemon killed mid-move leaves: the original set aside, a pointer to a dir not yet renamed into place.
    await rename(join(repo, ".git"), join(repo, ".git-relocating"));
    await writeFile(join(repo, ".git"), `gitdir: ${repoGitDir(historyRoot, "app")}\n`);

    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);

    expect(await readFile(join(repo, ".git"), "utf8")).toBe(`gitdir: ${repoGitDir(historyRoot, "app")}\n`);
    expect(await git(repo, "log", "--format=%s", "-1")).toBe("first");
    await expect(lstat(join(repo, ".git-relocating"))).rejects.toThrow();
});

test("a relocation cut short after the copy went into place only loses the aside", async () => {
    const { root, historyRoot, repo } = await workspace();
    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);
    await mkdir(join(repo, ".git-relocating", "refs"), { recursive: true });

    await ensureRepoGitDirs(workspacePaths(root), historyRoot, logger);

    await expect(lstat(join(repo, ".git-relocating"))).rejects.toThrow();
    expect(await git(repo, "log", "--format=%s", "-1")).toBe("first");
});
