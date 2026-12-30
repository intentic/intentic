import { existsSync } from "node:fs";
import { chmod, cp, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import { commit, newRepo, sh, tempDir, write } from "../git.testing.js";
import { changedFiles, changesAgainstBase, changesBetweenRefs, dirtyPathsAcross, MAX_REPO_CHANGES, statusPaths } from "./changes.js";
import { cherryPick, commitChanges, commitLog, dropCommit, revertCommit } from "./changes-commits.js";
import { askAgainstRef, askBetweenRefs, askWorking, commitFileDiff, conflictedFileDiff, fileDiffs, refFileDiff, stagedFileDiff, unstagedFileDiff, workingFileDiff } from "./changes-diff.js";
import { commitIndex, commitOnly, discardPaths, stageAll, stagePaths, unstagePaths } from "./changes-index.js";

const author = { name: "intentic", email: "agent@intentic.dev" };

const repo = async (files: Record<string, string> = {}): Promise<string> => newRepo(await tempDir(), { ".gitignore": ".env*\n", "a.txt": "one\n", ...files });
const unborn = async (): Promise<string> => {
    const dir = await tempDir();
    await sh(dir, "init", "-q", "--initial-branch=main");
    return dir;
};
// Stopped mid-merge on `a.txt`.
const conflicted = async (): Promise<string> => {
    const dir = await repo();
    await sh(dir, "checkout", "-q", "-b", "side");
    await commit(dir, { "a.txt": "theirs\n" });
    await sh(dir, "checkout", "-q", "main");
    await commit(dir, { "a.txt": "ours\n" });
    await expect(sh(dir, "merge", "side")).rejects.toThrow();
    return dir;
};

const status = (dir: string): Promise<string> => sh(dir, "-c", "core.fileMode=false", "status", "--porcelain", "-uall");
const read = (dir: string, path: string): Promise<string> => readFile(join(dir, path), "utf8");
const mode = async (dir: string, path: string): Promise<string> => (await sh(dir, "ls-tree", "HEAD", "--", path)).split(" ")[0]!;
const byPath = (changes: readonly GitChange[]): GitChange[] => changes.toSorted((a, b) => (a.path < b.path ? -1 : 1));
const counted = (path: string, state: GitChange["status"], additions: number, deletions: number): GitChange => ({ path, status: state, additions, deletions });

test("the scan splits what is staged from what is not, each side with its own counts, in three reads that take no lock", async () => {
    const dir = await repo({ "old.txt": "x\n", "moved.txt": "one\ntwo\nthree\n" });
    await write(dir, { "a.txt": "two\n", "fresh.txt": "hello\n" });
    await writeFile(join(dir, "blob.bin"), Buffer.from([0, 1, 2, 0, 4]));
    await sh(dir, "mv", "moved.txt", "here.txt");
    await sh(dir, "add", "-A");
    await write(dir, { "a.txt": "three\n", "old.txt": undefined, "here.txt": "one\ntwo\nthree\nfour\n", "new/b.txt": "b\n", ".env": "SECRET=x\n" });
    const runs: (readonly string[])[] = [];
    const counting: GitRunner = (at, args, env) => {
        runs.push(args);
        return defaultGit(at, args, env);
    };

    const scan = await changedFiles(dir, counting);
    expect(scan).toMatchObject({ branch: "main", head: await sh(dir, "rev-parse", "HEAD"), conflicted: [] });
    expect(byPath(scan.staged)).toEqual([
        counted("a.txt", "modified", 1, 1),
        { path: "blob.bin", status: "added" },
        counted("fresh.txt", "added", 1, 0),
        { ...counted("here.txt", "renamed", 0, 0), from: "moved.txt" },
    ]);
    expect(byPath(scan.unstaged)).toEqual([
        counted("a.txt", "modified", 1, 1),
        counted("here.txt", "modified", 1, 0),
        counted("new/b.txt", "added", 1, 0),
        counted("old.txt", "deleted", 0, 1),
    ]);
    expect(runs).toHaveLength(3);
    // A poller must not take index.lock for a read-only refresh: agents race it for that lock.
    expect(runs[0]).toContain("--no-optional-locks");

    // Read around every shell command a turn runs, so the paths alone cost one.
    expect((await statusPaths(dir, counting)).toSorted()).toEqual(["a.txt", "a.txt", "blob.bin", "fresh.txt", "here.txt", "here.txt", "moved.txt", "new/b.txt", "old.txt"]);
    expect(runs).toHaveLength(4);
});

test("a repository with no commit yet lists, stages and unstages like any other, with no HEAD and an empty log", async () => {
    const dir = await unborn();
    await write(dir, { "a.txt": "one\n" });
    const added = [counted("a.txt", "added", 1, 0)];
    const loose = await changedFiles(dir);
    expect(loose).toMatchObject({ branch: "main", staged: [], unstaged: added });
    expect(loose.head).toBeUndefined();
    await stagePaths(dir, ["a.txt"]);
    expect(await changedFiles(dir)).toMatchObject({ staged: added, unstaged: [] });
    await unstagePaths(dir, ["a.txt"]);
    expect(await changedFiles(dir)).toMatchObject({ staged: [], unstaged: added });
    expect((await commitLog(dir, 50)).commits).toEqual([]);
    await discardPaths(dir, undefined);
    expect(await status(dir)).toBe("");
});

test("an unmerged path is a list of its own until it is staged, which resolves it; a partial commit mid-merge is refused and resolves nothing", async () => {
    const dir = await conflicted();
    const inConflict = { conflicted: [{ path: "a.txt", status: "conflicted" as const }], staged: [], unstaged: [] };
    expect(await changedFiles(dir)).toMatchObject(inConflict);
    // An unmerged path has no stage 0, so its diff is HEAD against what the merge left, markers and all.
    const diff = await conflictedFileDiff(dir, "a.txt");
    expect(diff.before).toBe("ours\n");
    expect(diff.after).toContain("<<<<<<<");

    await expect(commitOnly(dir, ["a.txt"], "partial", author)).rejects.toThrow("partial commit during a merge");
    expect(await changedFiles(dir)).toMatchObject(inConflict);

    await write(dir, { "a.txt": "resolved\n" });
    await stagePaths(dir, ["a.txt"]);
    expect(await changedFiles(dir)).toMatchObject({ conflicted: [], staged: [counted("a.txt", "modified", 1, 1)] });
    expect(await commitIndex(dir, "resolve the merge", author)).toBe(true);
    expect((await sh(dir, "rev-list", "--parents", "-n", "1", "HEAD")).split(" ")).toHaveLength(3);
});

// The review header, a land's stats and the fleet card all sum these rows, off a checkout and off its archived branch.
test("a conversation's delta is one row per path however far each got, and reads the same once it is all on the branch", async () => {
    const dir = await repo({ "moved.txt": "one\ntwo\nthree\n" });
    // Both passes ask for renames themselves, or the name list and the counts disagree.
    await sh(dir, "config", "diff.renames", "false");
    const base = await sh(dir, "rev-parse", "HEAD");
    await sh(dir, "checkout", "-q", "-b", "agent/c1");
    await sh(dir, "mv", "moved.txt", "here.txt");
    await commit(dir, { "a.txt": "committed\n" });
    await write(dir, { "staged.txt": "staged\n" });
    await sh(dir, "add", "staged.txt");
    // Counted from disk by git's own rules: a partial last line is a line, an empty file a real zero, a binary no count.
    await write(dir, { "a.txt": "unstaged on top\n", "fresh.txt": "one\ntwo", "empty.txt": "", ".env": "SECRET=x\n" });
    await writeFile(join(dir, "blob.bin"), Buffer.from([0x61, 0x00, 0x62]));
    const delta = [
        counted("a.txt", "modified", 1, 1),
        { path: "blob.bin", status: "added" as const },
        counted("empty.txt", "added", 0, 0),
        counted("fresh.txt", "added", 2, 0),
        { ...counted("here.txt", "renamed", 0, 0), from: "moved.txt" },
        counted("staged.txt", "added", 1, 0),
    ];
    expect(byPath(await changesAgainstBase(dir, base))).toEqual(delta);
    await commit(dir);
    expect(byPath(await changesAgainstBase(dir, base))).toEqual(delta);
    await sh(dir, "checkout", "-q", "main");
    expect(byPath(await changesBetweenRefs(dir, base, "agent/c1"))).toEqual(delta);
});

test("a delta counts every untracked file, where the scan stops counting at the rows it ships", async () => {
    const dir = await repo();
    const total = MAX_REPO_CHANGES + 20;
    await write(dir, Object.fromEntries(Array.from({ length: total }, (_, index) => [`gen/f${index}.txt`, "a\nb\n"])));
    const lines = (changes: readonly GitChange[]) => changes.reduce((sum, { additions }) => sum + (additions ?? 0), 0);
    expect(lines(await changesAgainstBase(dir, "HEAD"))).toBe(total * 2);
    expect(lines((await changedFiles(dir)).unstaged)).toBe(MAX_REPO_CHANGES * 2);
});

// The Stop hook reads this beside the edit ledger, so a nested repository's paths come back under its own prefix.
test("dirtyPathsAcross names every changed path of the root and its nested repos, root-relative", async () => {
    const root = await repo();
    await newRepo(join(root, "app"), { "x.ts": "1\n" });
    await write(root, { "a.txt": "two\n", "app/x.ts": "2\n", "app/new.ts": "3\n" });
    expect((await dirtyPathsAcross(root, ["app"])).toSorted()).toEqual(["a.txt", "app/new.ts", "app/x.ts"]);
});

test("commitLog pages newest first, saying whether more is behind, with bodies, parents, refs and the head", async () => {
    const dir = await repo();
    const second = await commit(dir, {}, "second\n\nwith a body");
    const third = await commit(dir, {}, "third");
    await sh(dir, "tag", "v1");
    const first = await commitLog(dir, 2);
    expect(first).toMatchObject({
        branch: "main",
        hasMore: true,
        commits: [
            { sha: third, subject: "third", body: "", parents: [second], refs: ["main", "tag: v1"], head: true, author: "t", email: "t@t" },
            { sha: second, subject: "second", body: "with a body", refs: [], head: false },
        ],
    });
    expect(first.commits).toHaveLength(2);
    expect(await commitLog(dir, 2, 2)).toMatchObject({ hasMore: false, commits: [{ subject: "init", parents: [] }] });
    expect((await commitLog(dir, 3)).hasMore).toBe(false);
});

test("one commit's files and their two sides, the first commit's read as additions", async () => {
    const dir = await repo();
    const root = await sh(dir, "rev-parse", "HEAD");
    const head = await commit(dir, { "a.txt": "two\n", "new.txt": "n\n" });
    expect(await commitChanges(dir, head)).toEqual([counted("a.txt", "modified", 1, 1), counted("new.txt", "added", 1, 0)]);
    expect(await commitChanges(dir, root)).toContainEqual(counted("a.txt", "added", 1, 0));
    expect(await commitFileDiff(dir, head, "a.txt")).toEqual({ before: "one\n", after: "two\n" });
    expect(await commitFileDiff(dir, root, "a.txt")).toEqual({ after: "one\n" });
});

test("a revert, a pick and a drop land on the branch, and one that conflicts leaves nothing half done", async () => {
    const dir = await repo();
    const target = await commit(dir, { "a.txt": "two\n" }, "two");
    expect(await revertCommit(dir, target, author)).toEqual({ ok: true });
    expect(await read(dir, "a.txt")).toBe("one\n");
    expect(await cherryPick(dir, target, author)).toEqual({ ok: true });
    expect(await read(dir, "a.txt")).toBe("two\n");
    await commit(dir, { "a.txt": "three\n" }, "three");
    expect(await revertCommit(dir, target, author)).toEqual({ ok: false, reason: "conflict" });
    expect(existsSync(join(dir, ".git", "REVERT_HEAD"))).toBe(false);
    expect(await status(dir)).toBe("");

    const drop = await commit(dir, { "b.txt": "b\n" }, "add b");
    await commit(dir, { "c.txt": "c\n" }, "add c");
    expect(await dropCommit(dir, drop, author)).toEqual({ ok: true });
    // Still on the branch: `HEAD` named as the rebase's branch would have detached it.
    expect(await sh(dir, "branch", "--show-current")).toBe("main");
    expect((await sh(dir, "log", "--format=%s", "main")).split("\n").slice(0, 2)).toEqual(["add c", "three"]);
    expect(existsSync(join(dir, "b.txt"))).toBe(false);
});

test("a commit takes the staged paths and nothing else, a deletion included, and is no commit when none are", async () => {
    const dir = await repo({ "gone.txt": "x\n" });
    await write(dir, { "gone.txt": undefined, "mine.txt": "mine\n", "other.txt": "somebody else's\n" });
    expect(await commitIndex(dir, "nothing staged", author)).toBe(false);
    await stagePaths(dir, ["gone.txt", "mine.txt"]);
    expect(await commitIndex(dir, "feat: mine", author)).toBe(true);
    expect(await sh(dir, "show", "--format=%s", "--name-status", "HEAD")).toBe("feat: mine\n\nD\tgone.txt\nA\tmine.txt");
    expect(await status(dir)).toBe("?? other.txt");
});

// Git reads a bare path after `--` as a pathspec: without `--literal-pathspecs`, brackets match untargeted siblings.
test("a path with glob characters is staged, unstaged and discarded alone, never with the sibling its brackets match", async () => {
    const dir = await repo({ "report[1].txt": "bracket\n", "report1.txt": "sibling\n" });
    await write(dir, { "report[1].txt": "edited\n", "report1.txt": "sibling edited\n", "fresh[1].txt": "new\n", "fresh1.txt": "new sibling\n" });
    await stagePaths(dir, ["report[1].txt"]);
    expect((await changedFiles(dir)).staged.map(({ path }) => path)).toEqual(["report[1].txt"]);
    await unstagePaths(dir, ["report[1].txt"]);
    expect((await changedFiles(dir)).staged).toEqual([]);
    await discardPaths(dir, ["report[1].txt", "fresh[1].txt"]);
    expect(await read(dir, "report[1].txt")).toBe("bracket\n");
    // Untracked, so one the brackets reached would be gone for good.
    expect(await status(dir)).toBe("M report1.txt\n?? fresh1.txt");
});

// The `.claude/skills` move to one link (store/skills/claude-skills.ts): what the folder tracked now sits beyond a link,
// and staging those deletions one by one failed with "beyond a symbolic link".
test("stages a deletion whose folder became a symbolic link, beside an ordinary path", async () => {
    const dir = await repo({ ".agents/skills/chrome/SKILL.md": "skill\n", ".claude/skills/notes.md": "mine\n" });
    await rm(join(dir, ".claude/skills"), { recursive: true });
    await symlink("../.agents/skills", join(dir, ".claude/skills"));
    await write(dir, { ".git/info/exclude": "/.claude/skills\n", "a.txt": "two\n" });
    await stagePaths(dir, [".claude/skills/notes.md", "a.txt"]);
    expect(await status(dir)).toBe("D  .claude/skills/notes.md\nM  a.txt");
});

// The daemon stages under core.fileMode=false, where git records a new file as 100644 whatever its disk mode: every new
// script a land committed reached other checkouts as "Permission denied" (2026-11), `commit --only` included.
test("an executable bit a file gained is recorded, by a stage, a whole-repo stage and a partial commit alike; one it lost is not", async () => {
    const dir = await repo({ "old.sh": "#!/bin/sh\n", "kept.sh": "#!/bin/sh\n" });
    await sh(dir, "update-index", "--chmod=+x", "kept.sh");
    await sh(dir, "commit", "-qm", "kept is executable");
    await write(dir, { "new.sh": "#!/bin/sh\n", "picked.sh": "#!/bin/sh\n", "swept.sh": "#!/bin/sh\n", "kept.sh": "#!/bin/sh\necho edited\n", "other.txt": "staged by someone else\n" });
    for (const script of ["old.sh", "new.sh", "picked.sh", "swept.sh"]) {
        await chmod(join(dir, script), 0o755);
    }
    await chmod(join(dir, "kept.sh"), 0o644);
    await sh(dir, "add", "other.txt");
    expect(await commitOnly(dir, ["new.sh", "old.sh", "kept.sh"], "feat: scripts", author)).toBe(true);
    // Someone else's staging is neither committed nor dropped, and the committed paths read clean.
    expect(await status(dir)).toBe("A  other.txt\n?? picked.sh\n?? swept.sh");
    expect(await commitOnly(dir, ["new.sh", "old.sh"], "nothing", author)).toBe(false);

    await stagePaths(dir, ["picked.sh"]);
    await commitIndex(dir, "picked", author);
    await stageAll(dir);
    await commitIndex(dir, "all", author);
    for (const script of ["old.sh", "new.sh", "kept.sh", "picked.sh", "swept.sh"]) {
        expect([script, await mode(dir, script)]).toEqual([script, "100755"]);
    }
    await write(dir, { "old.sh": undefined });
    expect(await commitOnly(dir, ["old.sh"], "drop it", author)).toBe(true);
    expect(await sh(dir, "ls-tree", "--name-only", "HEAD", "old.sh")).toBe("");
});

// A partial commit is made in a copy of the checkout's own index brought to HEAD (git.ts readTreeOnCopy), and must come out as the
// one made in an index read from HEAD alone, which is what refusing `--reset` leaves it.
const fromNothing: GitRunner = (at, args, env) => (args.includes("--reset") ? Promise.reject(new Error("refused")) : defaultGit(at, args, env));
const COMMITTED = ["edited.txt", "gone.txt", "from.txt", "to.txt", "tool.sh", "deep/new.txt", "deep/new.sh"];
const skip = (dir: string, ...paths: string[]): Promise<string> => sh(dir, "update-index", "--skip-worktree", ...paths);

test.each<[string, (dir: string) => Promise<unknown>]>([
    ["what the person staged", async () => {}],
    ["entries a stash pop left unmerged, with no merge to finish", async (dir) => {
        await sh(dir, "reset", "-q", "--hard");
        await write(dir, { "a.txt": "stashed\n" });
        await sh(dir, "stash");
        await commit(dir, { "a.txt": "committed\n" });
        await expect(sh(dir, "stash", "pop")).rejects.toThrow();
        expect(await sh(dir, "ls-files", "-u")).toContain("a.txt");
    }],
    ["a file git is told to skip, gone from the disk", async (dir) => {
        await skip(dir, "kept.txt");
        await rm(join(dir, "kept.txt"));
    }],
    // Marked too, and the one entry `read-tree --reset` would not take back to HEAD.
    ["a skipped file staged one way and edited another", async (dir) => {
        await skip(dir, "staged.txt");
        await write(dir, { "staged.txt": "a third way\n" });
    }],
])("a partial commit beside %s holds what one read from HEAD alone does, and leaves the rest of the index", async (_, prepare) => {
    const dir = await repo({ "edited.txt": "one\n", "gone.txt": "x\n", "from.txt": "moves\n", "tool.sh": "#!/bin/sh\n", "staged.txt": "one\n", "dropped.txt": "x\n", "kept.txt": "x\n", "kept.sh": "#!/bin/sh\n" });
    await write(dir, { "staged.txt": "theirs\n", "added.txt": "theirs\n", "dropped.txt": undefined });
    await sh(dir, "add", "-A");
    await sh(dir, "update-index", "--chmod=+x", "kept.sh", "edited.txt");
    await prepare(dir);
    await sh(dir, "config", "core.fileMode", "false");
    await rename(join(dir, "from.txt"), join(dir, "to.txt"));
    await write(dir, { "edited.txt": "two\n", "gone.txt": undefined, "deep/new.txt": "new\n", "deep/new.sh": "#!/bin/sh\n" });
    await Promise.all(["tool.sh", "deep/new.sh"].map((script) => chmod(join(dir, script), 0o755)));
    const twin = join(await tempDir(), "twin");
    await cp(dir, twin, { recursive: true, preserveTimestamps: true });
    const beside = async (at: string): Promise<string[]> => (await sh(at, "ls-files", "-s", "-v")).split("\n").filter((entry) => entry !== "" && !COMMITTED.includes(entry.split("\t")[1]!));
    const [before, head] = [await beside(dir), await sh(dir, "ls-tree", "-r", "HEAD")];

    const made = [];
    for (const [at, git] of [[dir, defaultGit], [twin, fromNothing]] as const) {
        expect(await commitOnly(at, COMMITTED, "feat: moved\n\nConversation-Id: c1", author, git)).toBe(true);
        expect(await commitOnly(at, COMMITTED.filter((path) => existsSync(join(at, path))), "again", author, git)).toBe(false);
        made.push([await sh(at, "log", "-1", "--format=%an <%ae>|%cn <%ce>|%T%n%B"), await sh(at, "ls-tree", "-r", "HEAD"), await sh(at, "ls-files", "-s", "-v"), await status(at)]);
    }
    expect(made[0]).toEqual(made[1]!);
    expect(await beside(dir)).toEqual(before);
    const outside = (tree: string): string[] => tree.split("\n").filter((entry) => !COMMITTED.includes(entry.split("\t")[1]!));
    expect(outside(made[0]![1]!)).toEqual(outside(head));
    expect(await sh(dir, "diff", "--no-renames", "--name-status", "HEAD~1", "HEAD")).toBe("A\tdeep/new.sh\nA\tdeep/new.txt\nM\tedited.txt\nD\tfrom.txt\nD\tgone.txt\nA\tto.txt\nM\ttool.sh");
    expect(await Promise.all(["tool.sh", "deep/new.sh", "deep/new.txt", "kept.sh"].map((path) => mode(dir, path)))).toEqual(["100755", "100755", "100644", "100644"]);
});

// Git does not look at a marked entry's file, so a copy that kept the mark would leave the edit out without a word.
test.each<[string, string[], string[]]>([
    ["assume-unchanged", ["--assume-unchanged"], ["deep/edited.txt", "deep/gone.txt"]],
    ["skip-worktree", ["--skip-worktree"], ["deep"]],
    ["both", ["--skip-worktree", "--assume-unchanged"], ["deep"]],
])("a partial commit holds the edit and the removal of files marked %s, and leaves them marked", async (_, marks, named) => {
    const dir = await repo({ "deep/edited.txt": "one\n", "deep/gone.txt": "x\n", "deep/plain.txt": "x\n" });
    for (const mark of marks) {
        await sh(dir, "update-index", mark, "deep/edited.txt", "deep/gone.txt");
    }
    const tags = await sh(dir, "ls-files", "-v");
    await write(dir, { "deep/edited.txt": "two\n", "deep/gone.txt": undefined });
    if (marks.includes("--skip-worktree")) {
        // By its own name, or in a folder with no other file, git refuses to stage one before there is any copy.
        await expect(commitOnly(dir, ["deep/edited.txt"], "named", author)).rejects.toThrow("sparse-checkout");
    }
    expect(await commitOnly(dir, named, "marked", author)).toBe(true);
    expect(await sh(dir, "diff", "--name-status", "HEAD~1", "HEAD")).toBe("M\tdeep/edited.txt\nD\tdeep/gone.txt");
    expect([await sh(dir, "show", "HEAD:deep/edited.txt"), await sh(dir, "ls-files", "-v")]).toEqual(["two", tags]);
});

// `diff-files` names an entry whose recorded time is not its file's: what the commit after it reads and hashes again.
test("a partial commit reads again only what it commits, and the first commit of a repository is made as before", async () => {
    const stale: string[] = [];
    const watching: GitRunner = async (at, args, env) => {
        if (args.includes("commit")) {
            stale.push((await defaultGit(at, ["diff-files", "--name-only"], env)).stdout);
        }
        return defaultGit(at, args, env);
    };
    const dir = await repo({ "b.txt": "b\n", "deep/c.txt": "c\n" });
    await write(dir, { "a.txt": "two\n", "b.txt": "theirs\n" });
    await sh(dir, "add", "b.txt");
    expect(await commitOnly(dir, ["a.txt"], "warm", author, watching)).toBe(true);
    // Staged by the person, so HEAD's copy of it is not the file's.
    expect(stale).toEqual(["b.txt\n"]);
    // With no index to copy, HEAD is read whole.
    await write(dir, { "a.txt": "three\n", ".git/index": undefined });
    expect(await commitOnly(dir, ["a.txt"], "cold", author)).toBe(true);
    expect(await sh(dir, "diff", "--name-status", "HEAD~1", "HEAD")).toBe("M\ta.txt");

    const fresh = await unborn();
    await write(fresh, { "a.txt": "one\n", "b.txt": "theirs\n" });
    await sh(fresh, "add", "b.txt");
    expect(await commitOnly(fresh, ["a.txt"], "first", author)).toBe(true);
    expect([await sh(fresh, "ls-tree", "-r", "--name-only", "HEAD"), await status(fresh)]).toEqual(["a.txt", "A  b.txt"]);
    // One git cannot read is refused as it is staged into, with nothing committed.
    await write(fresh, { "a.txt": "two\n", ".git/index": "no index at all" });
    await expect(commitOnly(fresh, ["a.txt"], "second", author)).rejects.toThrow("index file");
    expect(await sh(fresh, "rev-list", "--count", "HEAD")).toBe("1");
});

// A repository's hooks are programs in it, and the daemon's git runs as root: only a commit a person pressed, where no
// jailed turn could have written them, asks for them (git/attribution/panel-commit.ts).
test("commitIndex runs the repository's commit hooks only when asked to", async () => {
    const dir = await repo();
    await write(dir, { ".git/hooks/pre-commit": "#!/bin/sh\nexit 1\n", "a.txt": "two\n" });
    await chmod(join(dir, ".git/hooks/pre-commit"), 0o755);
    await stagePaths(dir, ["a.txt"]);
    await expect(commitIndex(dir, "refused", author, defaultGit, "run")).rejects.toThrow();
    expect(await commitIndex(dir, "captured", author)).toBe(true);
});

test("a discard restores, deletes and undoes both legs of a rename for exactly what it names, and leaves no emptied folder", async () => {
    const dir = await repo({ "from.txt": "moves\n", "web/index.html": "<html>\n" });
    await sh(dir, "mv", "from.txt", "to.txt");
    await write(dir, { "a.txt": "two\n", "junk/deep/run.out": "x\n", "junk/top.py": "x\n", "notes/drop.md": "x\n", "notes/keep.md": "x\n", "kept.txt": "x\n" });
    await discardPaths(dir, ["a.txt", "to.txt", "junk/deep/run.out", "junk/top.py", "notes/drop.md"]);
    expect(await status(dir)).toBe("?? kept.txt\n?? notes/keep.md");
    expect([await read(dir, "a.txt"), await read(dir, "from.txt"), existsSync(join(dir, "junk"))]).toEqual(["one\n", "moves\n", false]);

    // A folder is taken whole, in runs that do not grow with the thousands of files a scratch row can hold.
    await write(dir, { "web/index.html": "edited\n", "web/www/m1.js": "x", "web/www/m2.js": "x", "old/pkg/client.wasm": "w" });
    const verbs: string[] = [];
    await discardPaths(dir, ["web/", "old/"], (at, args, env) => {
        verbs.push(args[0] ?? "");
        return defaultGit(at, args, env);
    });
    expect(await status(dir)).toBe("?? kept.txt\n?? notes/keep.md");
    expect([await read(dir, "web/index.html"), existsSync(join(dir, "web/www")), existsSync(join(dir, "old"))]).toEqual(["<html>\n", false, false]);
    expect(verbs).not.toContain("status");
});

test("discarding everything clears staged and untracked work and keeps ignored files", async () => {
    const dir = await repo();
    await write(dir, { "a.txt": "two\n", "junk.txt": "junk\n", ".env": "SECRET=x\n" });
    await sh(dir, "add", "junk.txt");
    await discardPaths(dir, undefined);
    expect(await status(dir)).toBe("");
    expect([await read(dir, "a.txt"), existsSync(join(dir, "junk.txt")), await read(dir, ".env")]).toEqual(["one\n", false, "SECRET=x\n"]);
});

test("each side of a partly staged file is its own diff, with no side where a file has none and none shown for a binary", async () => {
    const dir = await repo({ "gone.txt": "gone\n" });
    await write(dir, { "a.txt": "two\n", "gone.txt": undefined });
    await sh(dir, "add", "-A");
    await write(dir, { "a.txt": "three\n", "fresh.txt": "fresh\n" });
    await writeFile(join(dir, "blob.bin"), Buffer.from([0, 1, 2]));
    expect(await stagedFileDiff(dir, "a.txt")).toEqual({ before: "one\n", after: "two\n" });
    expect(await unstagedFileDiff(dir, "a.txt")).toEqual({ before: "two\n", after: "three\n" });
    expect(await workingFileDiff(dir, "a.txt", "HEAD")).toEqual({ before: "one\n", after: "three\n" });
    expect(await stagedFileDiff(dir, "gone.txt")).toEqual({ before: "gone\n" });
    expect(await stagedFileDiff(dir, "fresh.txt")).toEqual({});
    expect(await unstagedFileDiff(dir, "fresh.txt")).toEqual({ after: "fresh\n" });
    expect(await unstagedFileDiff(dir, "blob.bin")).toEqual({ binary: true });
});

test("a symlink's diff is its target's text, whether it points at a folder or at nothing", async () => {
    const dir = await repo();
    await mkdir(join(dir, "folder"));
    await symlink("folder", join(dir, "link"));
    expect(await workingFileDiff(dir, "link", "HEAD")).toEqual({ after: "folder" });
    await sh(dir, "add", "link");
    await rm(join(dir, "link"));
    await symlink("missing", join(dir, "link"));
    expect(await unstagedFileDiff(dir, "link")).toEqual({ before: "folder", after: "missing" });
});

// Past MAX_FILE_DIFF_BYTES neither side travels: a patch of the changed regions goes instead, of the same two things.
const big = (marker: string): string => Array.from({ length: 40_000 }, (_, index) => (index === 20_000 ? marker : `line ${index} ${"x".repeat(10)}`)).join("\n");

test("an oversized file is a patch of the two sides its row compares, at the file's own line numbers", async () => {
    const dir = await repo({ "big.txt": big("base") });
    const base = await sh(dir, "rev-parse", "HEAD");
    await write(dir, { "big.txt": big("staged") });
    await sh(dir, "add", "-A");
    await write(dir, { "big.txt": big("worktree") });
    const changed = (before: string, after: string) => expect.stringMatching(new RegExp(`^@@ -19998,7 \\+19998,7 @@[^]*\\n-${before}\\n\\+${after}\\n[^]*$`));
    const sizes = { beforeBytes: expect.any(Number), afterBytes: expect.any(Number) };
    expect(await stagedFileDiff(dir, "big.txt")).toEqual({ partial: { ...sizes, patch: changed("base", "staged") } });
    expect(await unstagedFileDiff(dir, "big.txt")).toEqual({ partial: { ...sizes, patch: changed("staged", "worktree") } });
    expect(await workingFileDiff(dir, "big.txt", base)).toEqual({ partial: { ...sizes, patch: changed("base", "worktree") } });
    const tip = await commit(dir);
    expect(await refFileDiff(dir, "big.txt", base, tip)).toEqual({ partial: { ...sizes, patch: changed("base", "worktree") } });
    expect(await commitFileDiff(dir, tip, "big.txt")).toEqual({ partial: { ...sizes, patch: changed("base", "worktree") } });
});

test("several files' diffs read at once are each file's own, a refused or oversized one left without, on every kind of comparison", async () => {
    const dir = await repo({ "gone.txt": "gone\n", "zażółć 1.txt": "ą\n", "big.txt": big("base") });
    const base = await sh(dir, "rev-parse", "HEAD");
    await write(dir, { "a.txt": "two\n", "gone.txt": undefined, "zażółć 1.txt": "ć\n", "big.txt": big("staged") });
    await sh(dir, "add", "-A");
    await write(dir, { "a.txt": "three\n", "fresh.txt": "fresh\n" });
    const asks = [askWorking("a.txt", "staged"), askWorking("a.txt", "unstaged"), undefined, askWorking("big.txt", "staged"), askWorking("gone.txt", "staged"), askWorking("fresh.txt", "unstaged"), askWorking("zażółć 1.txt", "staged")];
    expect(await fileDiffs(dir, asks)).toEqual({
        diffs: [
            { diff: { before: "one\n", after: "two\n" } },
            { diff: { before: "two\n", after: "three\n" } },
            {},
            {},
            { diff: { before: "gone\n" } },
            { diff: { after: "fresh\n" } },
            { diff: { before: "ą\n", after: "ć\n" } },
        ],
    });
    expect(await fileDiffs(dir, [askAgainstRef("a.txt", base)])).toEqual({ diffs: [{ diff: { before: "one\n", after: "three\n" } }] });
    await sh(dir, "checkout", "-q", "-b", "agent/x");
    await commit(dir, { "a.txt": "tip\n" });
    expect(await fileDiffs(dir, [askBetweenRefs("a.txt", base, "agent/x")])).toEqual({ diffs: [{ diff: { before: "one\n", after: "tip\n" } }] });
});

test("an answer that is full stops early, in the order asked, and always holds the first files", async () => {
    const dir = await repo();
    const names = Array.from({ length: 24 }, (_, index) => `f${index}.txt`);
    await write(dir, Object.fromEntries(names.map((name) => [name, `${name}\n${"x".repeat(400_000)}`])));
    const { diffs } = await fileDiffs(dir, names.map((name) => askWorking(name, "unstaged")));
    expect(diffs.length).toBeGreaterThan(0);
    expect(diffs.length).toBeLessThan(names.length);
    expect(diffs.map(({ diff }) => diff?.after?.split("\n")[0])).toEqual(names.slice(0, diffs.length));
});

// Git compares neither: an untracked file is in no tree, and a first commit has no parent to name.
test("an oversized file with nothing to compare arrives as the head of itself, or as binary when it is no text", async () => {
    const dir = await unborn();
    const head = { partial: { afterBytes: expect.any(Number), patch: expect.stringMatching(/^@@ -0,0 \+1,\d+ @@\n\+line 0 x/), more: true } };
    await write(dir, { "big.txt": big("untracked") });
    await writeFile(join(dir, "dump.unknownext"), Buffer.concat([Buffer.from("PK"), Buffer.alloc(700 * 1024)]));
    expect(await unstagedFileDiff(dir, "big.txt")).toEqual(head);
    expect(await unstagedFileDiff(dir, "dump.unknownext")).toEqual({ binary: true, partial: { afterBytes: expect.any(Number) } });
    expect(await commitFileDiff(dir, await commit(dir), "big.txt")).toEqual(head);
});
