import { join } from "node:path";
import { type GitChange, isScratch, type ScratchPath } from "@intentic/sandbox-contract/schemas/git/git";
import { defaultGit, type GitRunner, politeGit } from "@intentic/base/git";
import { EMPTY_TREE } from "../../workspace/layout/git-layout.js";
import { readOnFeed, STATUS_AGE_MS } from "../feed/checkout-feed.js";
import { headShaFromFiles } from "../../store/git/head-files.js";
import { readWorkspaceFile, statWorkspaceFileSize } from "../../workspace/files/workspace-files.js";
import { parseNameStatusZ, parseNumstatZ, parseStatusV2 } from "./changes-porcelain.js";
import { gitlinkKinds } from "../gitlinks/gitlinks.js";
import { MAX_FILE_DIFF_BYTES } from "./diff-partial.js";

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

// Merges per-file +/- counts from `--numstat -z` onto a change list; `scope` matches the name-status list's own diff.
// No numstat entry (binary, or a skipped conflict) keeps counts undefined; untracked is withUntrackedLineStats's job.
const withLineStats = async (dir: string, scope: readonly string[], changes: GitChange[], git: GitRunner): Promise<GitChange[]> => {
    if (changes.length === 0) {
        return changes;
    }
    const { stdout } = await git(dir, ["diff", "--numstat", "-z", "--find-renames", ...scope]);
    const stats = parseNumstatZ(stdout);
    return changes.map((change) => {
        const stat = stats.get(change.path);
        return stat === undefined ? change : { ...change, ...stat };
    });
};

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

// Thousands of untracked paths would hold every file in memory at once; read a few at a time off a shared cursor.
// Files not in `untracked` are left exactly as the numstat pass returned them. `limit` caps how many untracked files
// are read for line counts, for a reader whose rows are cut to a cap anyway (the working-tree scan); a delta whose
// counts are totalled (changesAgainstBase: the review, a land's stats, the fleet card) counts every one.
const UNTRACKED_READ_CONCURRENCY = 8;
const withUntrackedLineStats = async (dir: string, untracked: readonly string[], changes: GitChange[], limit?: number): Promise<GitChange[]> => {
    if (untracked.length === 0) {
        return changes;
    }
    // Only count lines for the first `limit` untracked files; the rest ship without counts (truncated away by the cap).
    const toCount = limit !== undefined && limit < untracked.length ? untracked.slice(0, limit) : untracked;
    const stats = new Map<string, { additions: number; deletions: number }>();
    let cursor = 0;
    await Promise.all(
        Array.from({ length: Math.min(UNTRACKED_READ_CONCURRENCY, toCount.length) }, async () => {
            for (let index = cursor++; index < toCount.length; index = cursor++) {
                const path = toCount[index] ?? "";
                const stat = await untrackedLineStats(dir, path);
                if (stat !== undefined) {
                    stats.set(path, stat);
                }
            }
        }),
    );
    return changes.map((change) => {
        const stat = stats.get(change.path);
        return stat === undefined ? change : { ...change, ...stat };
    });
};

// Uncommitted work split as git and VSCode's SCM view model it: conflicted, staged (vs HEAD), unstaged (+ untracked).
// Staged and unstaged stay separate: a path can hold both with different statuses (a staged rename, then edited).
// Conflicts are their own list, never staged: an unmerged path has no stage 0, and git refuses to commit one.
// Three spawns, not seven: --no-optional-locks (skip index.lock), -uall (untracked dirs), --find-renames (renames).
export interface ChangedFiles {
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
    const { stdout } = await git(dir, ["--no-optional-locks", "status", "--porcelain=v2", "-z", "--branch", "-uall", "--find-renames"]);
    const { branch, head, conflicted, staged: parsedStaged, unstaged: parsedUnstaged, untracked, blobs, gitlinks, unmoved } = parseStatusV2(stdout);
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
    // Untracked files are unstaged by definition; appended at the end so tracked rows keep git's order.
    for (const path of untracked) {
        unstagedNames.push({ path, status: "added" });
    }
    // No numstat for a conflict: line counts have no answer across three stages, so the row shows none.
    const [staged, unstaged] = await Promise.all([
        withLineStats(dir, ["--cached", base], stagedNames, git),
        withLineStats(dir, [], unstagedNames, git).then((changes) => withUntrackedLineStats(dir, untracked, changes, MAX_REPO_CHANGES)),
    ]);
    // `head` rides along free from the status read; other readers would each spend a rev-parse for the same sha.
    return { ...(branch !== undefined ? { branch } : {}), ...(head !== undefined ? { head } : {}), conflicted, staged, unstaged, blobs };
};

// Cumulative delta vs a fixed base sha: committed work since base, plus staged/unstaged, merged with untracked files.
// The agents review reads a conversation worktree with this; `base` is where the worktree branched from.
// `scratch` (scratch.ts) is untracked and no capture will commit it, so it is no change of this checkout's.
export const changesAgainstBase = (dir: string, base: string, scratch: readonly ScratchPath[] = [], git: GitRunner = defaultGit): Promise<GitChange[]> =>
    readOnFeed(`against-base\u0000${base}\u0000${scratch.map((entry) => entry.path).join("\u0000")}`, dir, git, () =>
        readChangesAgainstBase(dir, base, scratch, git),
    );

const readChangesAgainstBase = async (dir: string, base: string, scratch: readonly ScratchPath[], git: GitRunner): Promise<GitChange[]> => {
    // --find-renames on both passes, or a rename splits into delete+add that numstat can only answer half of.
    const { stdout } = await git(dir, ["diff", "--name-status", "-z", "--find-renames", base]);
    const changes = new Map(parseNameStatusZ(stdout).map((change) => [change.path, change]));
    const untrackedOut = (await git(dir, ["ls-files", "--others", "--exclude-standard", "-z"])).stdout.split("\0");
    const untracked: string[] = [];
    for (const path of untrackedOut) {
        if (path !== "" && !changes.has(path) && !isScratch(path, scratch)) {
            changes.set(path, { path, status: "added" });
            untracked.push(path);
        }
    }
    // Same numstat pass as the working-tree review; untracked files added above are counted from disk instead.
    const counted = await withLineStats(dir, [base], [...changes.values()], git);
    return withUntrackedLineStats(dir, untracked, counted);
};

// Same cumulative delta as changesAgainstBase, from two refs instead of a checkout; what an archived review runs on.
// No untracked pass needed: archiving commits whatever the worktree held onto the branch first.
export const changesBetweenRefs = async (dir: string, base: string, tip: string, git: GitRunner = defaultGit): Promise<GitChange[]> => {
    const { stdout } = await git(dir, ["diff", "--name-status", "-z", "--find-renames", base, tip]);
    return withLineStats(dir, [base, tip], parseNameStatusZ(stdout), git);
};

// Every path one repo's status names, both names of a rename: the dirty set alone, one spawn, without the two numstat
// passes `changedFiles` spends on line counts. What the shell-edit tracker reads around every command a turn runs, over
// every repository of the workspace.
export const statusPaths = (dir: string, git: GitRunner = defaultGit): Promise<string[]> =>
    readOnFeed("status-paths", dir, git, () => readStatusPaths(dir, git), STATUS_AGE_MS);

const readStatusPaths = async (dir: string, git: GitRunner): Promise<string[]> => {
    const { stdout } = await git(dir, ["--no-optional-locks", "status", "--porcelain=v2", "-z", "-uall", "--find-renames"]);
    const { conflicted, staged, unstaged, untracked } = parseStatusV2(stdout);
    return [...[...conflicted, ...staged, ...unstaged].flatMap((change) => (change.from === undefined ? [change.path] : [change.path, change.from])), ...untracked];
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
