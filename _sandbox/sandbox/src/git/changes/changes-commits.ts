import type { GitChange } from "@intentic/sandbox-contract/schemas/git/git";
import type { GitCommit } from "@intentic/sandbox-contract/schemas/git/git-history";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { parseNameStatusZ, parseNumstatZ, withStats } from "./changes-porcelain.js";
import { identity } from "../git.js";
import type { CommitSigner } from "../../git-identity.js";
import { opt } from "../../opt.js";

// Commit graph: the paged log, one commit's file delta, and context-menu actions on a commit.
// Unlike the working-tree verbs (changes.ts, changes-index.ts), most of these move HEAD or rewrite history.
// Same injectable GitRunner as the rest of the review.

// Commit context-menu actions (VSCode "Git Graph" parity); ok/conflict is what sequence and HEAD-moving ops return.
// Non-destructive ref ops (branch/tag/checkout/reset) let git's own errors propagate, wrapped to Ok by the route.
export type ActionResult = { ok: true } | { ok: false; reason: string };

// Runs a sequence op that may conflict; on any failure, aborts cleanly so the worktree is never left mid-operation.
// `abort` is the op's own `--abort`, a no-op when nothing actually started.
export const runOrAbort = async (dir: string, args: readonly string[], abort: readonly string[], git: GitRunner): Promise<ActionResult> => {
    try {
        await git(dir, args);
        return { ok: true };
    } catch {
        await git(dir, abort).catch(() => undefined);
        return { ok: false, reason: "conflict" };
    }
};

// Creates a branch at a commit; non-destructive (HEAD and the worktree untouched), so no safety checkpoint is needed.
export const createBranchAt = async (dir: string, name: string, sha: string, git: GitRunner = defaultGit): Promise<void> => {
    await git(dir, ["branch", name, sha]);
};

// Deletes a tag locally, and optionally on the remote it was pushed to.
// Remote deletion is separate and best-effort: an unpushed tag makes `git push --delete` fail, not the local delete.
export const deleteTag = async (dir: string, name: string, remote: string | undefined, git: GitRunner = defaultGit): Promise<void> => {
    if (remote !== undefined) {
        await git(dir, ["push", remote, "--delete", `refs/tags/${name}`]).catch(() => undefined);
    }
    await git(dir, ["tag", "-d", name]);
};

// Pushes one tag by name, not `--tags`, so it never drags every other unpushed tag along; safe as a one-click action.
export const pushTag = async (dir: string, name: string, remote: string, git: GitRunner = defaultGit): Promise<ActionResult> => {
    try {
        await git(dir, ["push", remote, `refs/tags/${name}`]);
        return { ok: true };
    } catch {
        return { ok: false, reason: "push failed" };
    }
};

// Tag a commit (`git tag <name> <sha>`). Non-destructive, like a branch; a duplicate name is git's error.
export const createTagAt = async (dir: string, name: string, sha: string, git: GitRunner = defaultGit): Promise<void> => {
    await git(dir, ["tag", name, sha]);
};

// Checks out a ref/commit (a bare sha detaches HEAD); git's dirty-tree refusal propagates, so nothing is half-applied.
export const checkoutRef = async (dir: string, ref: string, git: GitRunner = defaultGit): Promise<void> => {
    await git(dir, ["checkout", ref]);
};

// Resets the branch to a commit; --hard discards the worktree (the route checkpoints first), --soft/--mixed keep it.
export const resetTo = async (dir: string, sha: string, mode: "soft" | "mixed" | "hard", git: GitRunner = defaultGit): Promise<void> => {
    await git(dir, ["reset", `--${mode}`, sha]);
};

// Reverts a commit (`git revert`): a new inverse commit, history grows, nothing is rewritten.
export const revertCommit = async (dir: string, sha: string, author: CommitSigner, git: GitRunner = defaultGit): Promise<ActionResult> =>
    runOrAbort(dir, [...identity(author), "revert", "--no-edit", sha], ["revert", "--abort"], git);

// Cherry-pick a commit onto the current branch (a new copy of its change).
export const cherryPick = async (dir: string, sha: string, author: CommitSigner, git: GitRunner = defaultGit): Promise<ActionResult> =>
    runOrAbort(dir, [...identity(author), "cherry-pick", sha], ["cherry-pick", "--abort"], git);

// Merge a commit into the current branch.
export const mergeCommit = async (dir: string, sha: string, author: CommitSigner, git: GitRunner = defaultGit): Promise<ActionResult> =>
    runOrAbort(dir, [...identity(author), "merge", "--no-edit", sha], ["merge", "--abort"], git);

// Rebase the current branch onto a commit (replays HEAD's commits on top of it, rewrites history).
export const rebaseOnto = async (dir: string, sha: string, author: CommitSigner, git: GitRunner = defaultGit): Promise<ActionResult> =>
    runOrAbort(dir, [...identity(author), "rebase", sha], ["rebase", "--abort"], git);

// Rebases only what's been added since `since` onto `sha`; everything at or before `since` is dropped, not replayed.
// No branch argument: naming one would check it out, and `HEAD` names a commit, not a branch, detaching it instead.
export const rebaseSince = async (dir: string, sha: string, since: string, author: CommitSigner, git: GitRunner = defaultGit): Promise<ActionResult> =>
    runOrAbort(dir, [...identity(author), "rebase", "--onto", sha, since], ["rebase", "--abort"], git);

// Drops a commit: replays everything after it onto its parent (`rebase --onto <sha>^ <sha>`).
// Same no-branch-argument reasoning as rebaseSince: naming `HEAD` there is a commit, not a branch, and detaches it.
export const dropCommit = async (dir: string, sha: string, author: CommitSigner, git: GitRunner = defaultGit): Promise<ActionResult> =>
    runOrAbort(dir, [...identity(author), "rebase", "--onto", `${sha}^`, sha], ["rebase", "--abort"], git);

// Paged commit log across all refs (--all), newest first; US/RS-delimited fields so multi-line bodies survive intact.
// Asks for one more commit than the page returns and drops it, so `hasMore` is answered truthfully, not guessed.
const RS = "\x1e";
const US = "\x1f";
export const commitLog = async (
    dir: string,
    limit: number,
    skip = 0,
    git: GitRunner = defaultGit,
): Promise<{ branch?: string; commits: GitCommit[]; hasMore: boolean }> => {
    const format = `${RS}%H${US}%h${US}%P${US}%an${US}%ae${US}%at${US}%D${US}%s${US}%b`;
    // Branch and log run concurrently; an unborn HEAD makes `git log` exit non-zero, an empty graph, not an error.
    // --decorate is required: git only loads ref decorations for a TTY, and the daemon runs git piped (non-TTY).
    const [branchOut, logOut] = await Promise.all([
        git(dir, ["branch", "--show-current"]),
        git(dir, ["log", "--all", "--decorate", "--topo-order", `--max-count=${limit + 1}`, `--skip=${skip}`, `--pretty=format:${format}`]).catch(
            () => undefined,
        ),
    ]);
    const branch = opt("branch", branchOut.stdout.trim() || undefined);
    const commits: GitCommit[] = [];
    for (const record of logOut?.stdout.split(RS) ?? []) {
        // %b (the body) is last, and may hold a separator of its own.
        const [sha = "", short = "", parents = "", author = "", email = "", at = "0", decorations = "", subject, ...body] = record.split(US);
        if (subject === undefined) {
            continue;
        }
        const refs = decorations.split(", ").filter((ref) => ref !== "");
        commits.push({
            sha,
            short,
            parents: parents.split(" ").filter((parent) => parent !== ""),
            subject,
            body: body.join(US).trim(),
            author,
            email,
            at: Number(at) * 1000,
            refs: refs.map((ref) => ref.replace(/^HEAD -> /, "")).filter((ref) => ref !== "HEAD"),
            head: refs.some((ref) => ref === "HEAD" || ref.startsWith("HEAD -> ")),
        });
    }
    // Probe row is dropped here, not by the caller: shipping it would make every page one commit too long.
    return { ...branch, commits: commits.slice(0, limit), hasMore: commits.length > limit };
};

// Files one commit changed vs its first parent; `--root` renders a root commit's files as additions instead of nothing.
// Merges name-status (status, renames) with numstat (+/- line counts) by path.
export const commitChanges = async (dir: string, sha: string, git: GitRunner = defaultGit): Promise<GitChange[]> => {
    // Two independent read-only diff-tree spawns on the same commit, run them concurrently.
    const [statusOut, statsOut] = await Promise.all([
        git(dir, ["diff-tree", "--no-commit-id", "--name-status", "-r", "-z", "--root", sha]),
        git(dir, ["diff-tree", "--no-commit-id", "--numstat", "-r", "-z", "--root", sha]),
    ]);
    return withStats(parseNameStatusZ(statusOut.stdout), parseNumstatZ(statsOut.stdout));
};
