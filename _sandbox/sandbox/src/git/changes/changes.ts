import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { type GitChange, isScratch, type ScratchPath } from "@intentic/sandbox-contract/schemas/git/git";
import { defaultGit, type GitRunner, politeGit } from "@intentic/base/git";
import { EMPTY_TREE } from "../../workspace/layout/git-layout.js";
import { readOnFeed, STATUS_AGE_MS } from "../feed/checkout-feed.js";
import { headShaFromFiles } from "../../store/git/head-files.js";
import { readWorkspaceFile, statWorkspaceFileSize } from "../../workspace/files/workspace-files.js";
import { type Delta, type LineStats, parseDeltaZ, withStats } from "./changes-porcelain.js";
import { readBySha } from "../feed/by-sha.js";
import { atHead, changedPathsOf, checkoutStatus } from "./checkout-status.js";
import { countedStaged, countedUnstaged } from "./line-stats.js";
import { gitlinkKinds } from "../gitlinks/gitlinks.js";
import { MAX_FILE_DIFF_BYTES } from "./diff-partial.js";
import { present } from "../../opt.js";

// Working-tree review: uncommitted changes (status vs HEAD) and the cumulative delta of an agent's checkout or branch.
// Rest of the review sits beside this file: porcelain parsers, index moves, diffs, and the commit graph.
// Runs against the real git dir; each function takes an injectable GitRunner (defaultGit shells out).

// Cap on changes the working-tree scan ships per repo (git.routes.ts capRepoChanges); the remainder is a count
// (`truncated`), not enumerated rows. Kept beside the scan, which counts lines only for the untracked files it can ship.
export const MAX_REPO_CHANGES = 500;

// Off the files where they say it plainly (head-files.ts), from git otherwise; only for the daemon's own runners, so a
// caller with a runner of its own (a test double) is answered by it.
const readHead = async (dir: string, git: GitRunner): Promise<string> => {
    // allow(silent-catch): a file this cannot read is git's to read, which answers or fails as it always did.
    const read = git === defaultGit || git === politeGit ? await headShaFromFiles(dir).catch(() => undefined) : undefined;
    return read ?? (await git(dir, ["rev-parse", "-q", "--verify", "HEAD"])).stdout.trim();
};

// HEAD's sha as `read` takes it; undefined when git answers with an exit status (unborn HEAD, no repository at `dir`).
// A git that never answered (spawn failure, kill, a dead forker) throws: read as unborn, a discard would untrack and
// clean every file.
const verifiedHead = async (read: () => Promise<string>): Promise<string | undefined> => {
    try {
        return await read();
    } catch (error) {
        if (typeof (error as { code?: unknown }).code === "number") {
            return undefined;
        }
        throw error;
    }
};

export const headSha = (dir: string, git: GitRunner = defaultGit): Promise<string | undefined> => verifiedHead(() => readHead(dir, git));

// The same answer, read once per change netd counted in the checkout (git/feed): HEAD, the branch it names and
// packed-refs all move the count. For a reader that asks every repo on every pass (the land-standing probe on each
// roster read). Only a sha is kept: an unborn HEAD is a failed read, so the next ask goes to git again.
export const feedHeadSha = (dir: string, git: GitRunner = defaultGit): Promise<string | undefined> =>
    verifiedHead(() => readOnFeed("head-sha", dir, git, () => readHead(dir, git)));

// An untracked file has no blob either side, so numstat never names it; counted the way git counts a file.
// Read directly, not shelled to `git diff --no-index`: that's one process per file across a whole dropped project.
const untrackedLineStats = async (dir: string, path: string): Promise<{ additions: number; deletions: number } | undefined> => {
    const abs = join(dir, path);
    const size = await statWorkspaceFileSize(abs);
    // Gone since the ls-files walk, or past what one read may hold (MAX_TEXT_BYTES); no counts either way.
    if (size === undefined || size > MAX_FILE_DIFF_BYTES) {
        return undefined;
    }
    // allow(silent-catch): a count is display only; one unreadable file shows none rather than failing the repo's whole list.
    const content = await readWorkspaceFile(abs).catch(() => undefined);
    if (content === undefined || content.includes("\0")) {
        return undefined;
    }
    return { additions: content === "" ? 0 : content.split("\n").length - (content.endsWith("\n") ? 1 : 0), deletions: 0 };
};

// Thousands of untracked paths would hold every file in memory at once; read a few at a time.
// Files not in `untracked` are left exactly as the numstat pass returned them. `limit` caps how many untracked files
// are read for line counts, for a reader whose rows are cut to a cap anyway (the working-tree scan); a delta whose
// counts are totalled (changesAgainstBase: the review, a land's stats, the fleet card) counts every one.
const UNTRACKED_READ_CONCURRENCY = 8;
const withUntrackedLineStats = async (dir: string, untracked: readonly string[], changes: GitChange[], limit?: number): Promise<GitChange[]> => {
    const stats: LineStats = new Map();
    await mapPool(untracked.slice(0, limit), UNTRACKED_READ_CONCURRENCY, async (path) => {
        stats.set(path, (await untrackedLineStats(dir, path)) ?? {});
    });
    return withStats(changes, stats);
};

// Uncommitted work split as git and VSCode's SCM view model it: conflicted, staged (vs HEAD), unstaged (+ untracked).
// Staged and unstaged stay separate: a path can hold both with different statuses (a staged rename, then edited).
// Conflicts are their own list, never staged: an unmerged path has no stage 0, and git refuses to commit one.
// The status is the checkout's shared one (checkout-status.ts), with a numstat a side for the rows that moved (line-stats.ts).
interface ChangedFiles {
    branch?: string;
    head?: string;
    conflicted: GitChange[];
    staged: GitChange[];
    unstaged: GitChange[];
    // Each side's blob name, for the caller counting code (code-counts.ts); free here, a spawn per file elsewhere.
    blobs: Map<string, { head?: string; index?: string }>;
}

// Read once per change netd counted in the checkout (git/feed): an untouched one answers from memory.
export const changedFiles = (dir: string, git: GitRunner = defaultGit): Promise<ChangedFiles> =>
    readOnFeed("changed-files", dir, git, () => readChangedFiles(dir, git), STATUS_AGE_MS);

const readChangedFiles = async (dir: string, git: GitRunner): Promise<ChangedFiles> => {
    const { branch, head, conflicted, staged: parsedStaged, unstaged: parsedUnstaged, untracked, blobs, gitlinks, unmoved } = await checkoutStatus(dir, git);
    // A row that is another repository says which kind, so the panel can offer the one move that clears it (gitlinks.ts).
    const kinds = await gitlinkKinds(dir, gitlinks, git);
    const kindOf = (change: GitChange): GitChange => {
        const repository = kinds.get(change.path);
        return repository === undefined ? change : { ...change, repository };
    };
    // A declared submodule edited inside but still on the commit the index records has no row here: staging it records
    // nothing, and its edits are listed and committed in its own repository's section. Listed, it sat in the parent's
    // Unstaged as "modified" through every commit (shinobi-society, 2026-12). An embedded repository's row stays, the
    // one place its Stop tracking is offered (GitHub issue #69).
    const pointerMoved = (change: GitChange): boolean => !(unmoved.has(change.path) && kinds.get(change.path) === "submodule");
    const stagedNames = kinds.size === 0 ? parsedStaged : parsedStaged.map(kindOf);
    const unstagedNames = kinds.size === 0 ? parsedUnstaged : parsedUnstaged.filter(pointerMoved).map(kindOf);
    // On an unborn HEAD the empty tree stands in for a commit, so a first commit in progress reports staged files.
    const base = head ?? EMPTY_TREE;
    // No numstat for a conflict: line counts have no answer across three stages, so the row shows none.
    const [staged, tracked] = await Promise.all([
        countedStaged(dir, base, stagedNames, { blobs, gitlinks }, git),
        countedUnstaged(dir, unstagedNames, { blobs, gitlinks }, git),
    ]);
    // Untracked files are unstaged by definition; appended at the end so tracked rows keep git's order.
    const unstaged = await withUntrackedLineStats(dir, untracked, [...tracked, ...untracked.map((path): GitChange => ({ path, status: "added" }))], MAX_REPO_CHANGES);
    // `head` rides along free from the status read; other readers would each spend a rev-parse for the same sha.
    return { ...present({ branch, head }), conflicted, staged, unstaged, blobs };
};

// What `range` changed: its rows with their line counts, and each side's blob name. One run for all three, where the rows,
// their counts and the names a review holds its marks against were a walk of the tree each. --find-renames, or a rename
// splits into a delete and an add.
const readDelta = async (dir: string, range: readonly string[], git: GitRunner): Promise<Delta> =>
    parseDeltaZ((await git(dir, ["diff", "--raw", "--numstat", "-z", "--no-abbrev", "--find-renames", ...range])).stdout);

/** What differs between two commits, or two names of commits. */
export const deltaBetween = async (dir: string, base: string, tip: string, git: GitRunner = defaultGit): Promise<Delta> =>
    base === tip ? { changes: [], names: new Map() } : readBySha("delta", dir, [base, tip], git, () => readDelta(dir, [base, tip], git));

/** What the checkout's tracked files hold that `base` does not, committed or not. A tree that reads as its HEAD differs
 *  from `base` by what the two commits do, and by nothing where they are one: every repository of a conversation that it
 *  never wrote in. */
export const deltaAgainst = async (dir: string, base: string, git: GitRunner = defaultGit): Promise<Delta> => {
    const status = await checkoutStatus(dir, git);
    return status.head !== undefined && atHead(status)
        ? deltaBetween(dir, base, status.head, git)
        : readOnFeed(`delta\u0000${base}`, dir, git, () => readDelta(dir, [base], git));
};

// Cumulative delta vs a fixed base sha: committed work since base, plus staged/unstaged, merged with untracked files.
// The agents review reads a conversation worktree with this; `base` is where the worktree branched from.
// `scratch` (scratch.ts) is untracked and no capture will commit it, so it is no change of this checkout's.
export const changesAgainstBase = (dir: string, base: string, scratch: readonly ScratchPath[] = [], git: GitRunner = defaultGit): Promise<GitChange[]> =>
    readOnFeed(`against-base\u0000${base}\u0000${scratch.map((entry) => entry.path).join("\u0000")}`, dir, git, () =>
        readChangesAgainstBase(dir, base, scratch, git),
    );

const readChangesAgainstBase = async (dir: string, base: string, scratch: readonly ScratchPath[], git: GitRunner): Promise<GitChange[]> => {
    const { changes } = await deltaAgainst(dir, base, git);
    const { untracked } = await checkoutStatus(dir, git);
    const tracked = new Set(changes.map((change) => change.path));
    // Untracked files have no blob on either side, so they are counted from disk instead.
    const added = untracked.filter((path) => !tracked.has(path) && !isScratch(path, scratch));
    return withUntrackedLineStats(dir, added, [...changes, ...added.map((path): GitChange => ({ path, status: "added" }))]);
};

// Same cumulative delta as changesAgainstBase, from two refs instead of a checkout; what an archived review runs on.
// No untracked pass needed: archiving commits whatever the worktree held onto the branch first.
export const changesBetweenRefs = async (dir: string, base: string, tip: string, git: GitRunner = defaultGit): Promise<GitChange[]> =>
    (await deltaBetween(dir, base, tip, git)).changes;

// Every path one repo's status names, both names of a rename: the dirty set alone, without the two numstat passes
// `changedFiles` spends on line counts. What the shell-edit tracker reads around every command a turn runs, over every
// repository of the workspace.
export const statusPaths = async (dir: string, git: GitRunner = defaultGit): Promise<string[]> => {
    const status = await checkoutStatus(dir, git);
    return [...changedPathsOf(status), ...status.untracked];
};

// Every path the working trees under `root` have changed, root-relative, across the root repo and each nested one.
// A nested repo shows as one untracked entry in the root's own status; dropped here since it answers for itself.
// One status per repo and nothing else: paths only, so no line counts and no untracked file is read.
export const dirtyPathsAcross = async (root: string, repos: readonly string[], git: GitRunner = defaultGit): Promise<string[]> => {
    const nested = new Set(repos.flatMap((repo) => [repo, `${repo}/`]));
    const paths = new Set<string>();
    const collect = async (dir: string, prefix: string): Promise<void> => {
        for (const path of await statusPaths(dir, git).catch((): string[] => [])) {
            if (!(prefix === "" && nested.has(path))) {
                paths.add(prefix === "" ? path : `${prefix}/${path}`);
            }
        }
    };
    await Promise.all([collect(root, ""), ...repos.map((repo) => collect(join(root, repo), repo))]);
    return [...paths];
};
