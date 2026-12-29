import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { writeFileAtomic } from "@intentic/base/fs";
import { STATE_DIR } from "@intentic/constants";
import { DEFINITION_SOURCES } from "../../definition/definition.js";
import { convergeSharedConfig } from "../../git/remote/repo-git-dirs.js";
import { repositoryOf } from "../../store/git/git-dir.js";
import { awaitFolder, stopAwaitingFolder } from "../../workspace/layout/awaited-folders.js";
import { EMPTY_TREE, repoGitDir } from "../../workspace/layout/git-layout.js";
import { discoverRepos, ROOT_REPO } from "../../workspace/layout/repo-discovery.js";
import type { RunnerIdentity } from "../runner-identity.js";
import {
    git,
    isAncestor,
    MIRRORED_REF,
    PARENT_MAIN_REF,
    pathsOf,
    revParse,
    RUNNER_COMMITTER,
    type RunnerSyncDeps,
    type SyncRepo,
    type SyncSay,
} from "./mirror-git.js";
import { onParentMain, type Standing, standingIn } from "./mirror-standing.js";
import { filesWritten, type SyncNow } from "./sync-progress.js";

/* A RUNNER'S /work IS A COPY OF ITS PARENT'S MAIN LINES, AND A COPY NEVER ARGUES WITH WHAT IT COPIES.

   Nobody works in it: every turn has a checkout of its own, cut from it. Yet it was moved with a plain `git checkout`,
   which refuses whenever the working dir holds something the parent's main line would write over, and each refusal ended
   every turn sent there until a person repaired the runner: the runner's own daemon editing its definition (2026-11-17,
   every placement of the shinobi-society audit), the same files not tracked yet (2026-11-24), and a folder of the root
   repo that had become a repository of its own (2026-12-25, `integra/`). Each was met with one more thing to set aside.

   So the move is one git does not refuse (`checkout -f`), and what this copy holds of its own is asked in one way, whatever
   made it: how its working dir differs from what was last checked out here (MIRRORED_REF), staged, unstaged or committed
   alike, plus the untracked files the parent's line now writes to. Of that,
   - the runner's own definition (DEFINITION_SOURCES in the root repo) is put back: its live stores, which win over what
     the workspace delivers;
   - the rest of the root repo's state folder is the daemon's converting and tidying of files the parent also sends, and
     goes;
   - anything else can only be a person's, by hand in a terminal here: kept under a rescue ref, named in the sync's lines.

   Asked only of a repo about to move (2026-12-28). Until then every pull looked for edits in every repo and put them back,
   moved or not, at half a second a turn; a person's edit here now stands until that repo's main line next moves.

   And it holds the parent's repositories, no others, the root repo moved before the rest: another repository's folder is
   the root repo's until its new main line lets go of it, and only then can it be filled. */

// Where a person's edits in the mirror's own working dir are kept before it moves on. Git's own ref namespace, inside the
// repo's git dir on /history: nothing of it is a path under /work.
const RESCUE_PREFIX = "refs/runner-rescue/main-line/";
// Beyond this many the oldest go: until 2026-12-25 the daemon's own edits made one a pull, and omen's runner kept 49.
const RESCUES_KEPT = 10;

const LSTATS_AT_ONCE = 32;

// Files written out by four processes, as for a conversation's checkout and with its measurements (conversations/worktrees/
// lifecycle/shared-checkout.ts): a first checkout is every file, with a turn waiting on it.
const CHECKOUT_WORKERS = ["-c", "checkout.workers=4"] as const;

const workingDirOf = (deps: Pick<RunnerSyncDeps, "workspaceRoot">, dir: string): string =>
    dir === "" ? deps.workspaceRoot : join(deps.workspaceRoot, dir);

/** A repo of the mirror: where its files and its git are. */
export interface Mirror {
    readonly repo: string;
    readonly dir: string;
    readonly gitDir: string;
}

export const mirrorOf = (deps: Pick<RunnerSyncDeps, "workspaceRoot" | "historyRoot">, { repo, dir }: Pick<SyncRepo, "repo" | "dir">): Mirror => ({
    repo,
    dir: workingDirOf(deps, dir),
    gitDir: repoGitDir(deps.historyRoot, repo),
});

const isDirectory = async (path: string): Promise<boolean> => (await lstat(path).catch(undefinedIfMissing))?.isDirectory() === true;

/**
 * The repo's git dir on /history, made when this mirror has none: what a fetch needs, with nothing of its working dir
 * touched yet.
 */
export const ensureGitDir = async (identity: RunnerIdentity, deps: RunnerSyncDeps, { gitDir }: Mirror): Promise<void> => {
    const held = await git(identity, deps.historyRoot, ["rev-parse", "--resolve-git-dir", gitDir]).then(
        () => true,
        () => false,
    );
    if (held) {
        return;
    }
    await awaitFolder(gitDir);
    // Bare only as it is made, which is the one way to make a git dir that names no working dir.
    await git(identity, deps.historyRoot, ["init", "--bare", gitDir]);
    await git(identity, gitDir, ["config", "core.bare", "false"]);
    await convergeSharedConfig(gitDir);
};

// Whether the folder's own `.git` leads to this mirror's git dir, however either path is spelt.
const isLinked = async ({ dir, gitDir }: Mirror): Promise<boolean> => {
    const repository = await repositoryOf(dir);
    return repository !== undefined && repository === (await realpath(gitDir).catch(undefinedIfMissing));
};

// The working dir's pointer to its git dir. Checked on every move: git run in a nested folder without one finds the repo
// around it instead, and would check this repo's main line out into that.
const linkWorkingDir = async (mirror: Mirror, say: SyncSay): Promise<void> => {
    const { repo, dir, gitDir } = mirror;
    await mkdir(dir, { recursive: true });
    const link = join(dir, ".git");
    if (await isDirectory(link)) {
        // A repository somebody made in this folder by hand: whole, and out of the way.
        const aside = `.git-aside-${Date.now()}`;
        await rename(link, join(dir, aside));
        say(`${repo}: a repository made by hand in the runner's copy is kept in ${join(dir, aside)}`);
    }
    await writeFileAtomic(link, `gitdir: ${gitDir}\n`);
    await stopAwaitingFolder(gitDir);
};

/**
 * What a mirror from before MIRRORED_REF was last moved to: the main line it last fetched, when what it has checked out
 * stands on that. Asked before a fetch moves the line on; unanswered, the next move takes nothing here as checked out.
 */
export const adoptMirrored = async (identity: RunnerIdentity, { gitDir }: Mirror, { mirrored, parentMain }: Standing): Promise<void> => {
    if (mirrored !== "" || parentMain === "") {
        return;
    }
    if (await isAncestor(identity, gitDir, parentMain, await revParse(identity, gitDir, "HEAD"))) {
        await git(identity, gitDir, ["update-ref", MIRRORED_REF, parentMain]);
    }
};

// Submodule entries are never an edit: a nested repository is a mirror of its own, and the root repo's entry for it trails
// it most of the time.
const DIFF = ["diff", "--name-only", "--no-renames", "--ignore-submodules=all", "-z"];

const onDisk = async (dir: string, paths: readonly string[]): Promise<string[]> => {
    const found: string[] = [];
    await mapPool(paths, LSTATS_AT_ONCE, async (path) => {
        // a path that cannot be looked at (a file where a folder is due) holds nothing to keep.
        if ((await lstat(join(dir, path)).catch(() => undefined)) !== undefined) {
            found.push(path);
        }
    });
    return found;
};

// What this working dir holds that moving it from `from` to `incoming` would take: edits of any kind since `from`, and
// files `incoming` adds where one already stands.
const heldHere = async (identity: RunnerIdentity, dir: string, from: string, incoming: string): Promise<string[]> => {
    const edited = from === "" ? [] : pathsOf(await git(identity, dir, [...DIFF, from]));
    if (from === incoming) {
        return edited;
    }
    const added = pathsOf(await git(identity, dir, [...DIFF, "--diff-filter=A", from === "" ? EMPTY_TREE : from, incoming]));
    return [...new Set([...edited, ...(await onDisk(dir, added))])];
};

// Commits `paths` as they stand in the working dir, over `from`, without touching its index; the empty string when the
// parent's line says the same of every one.
const snapshot = async (identity: RunnerIdentity, dir: string, paths: readonly string[], from: string, incoming: string): Promise<string> => {
    const scratch = await mkdtemp(join(tmpdir(), "runner-mirror-"));
    try {
        const env = { GIT_INDEX_FILE: join(scratch, "index") };
        const list = join(scratch, "paths");
        await writeFile(list, paths.join("\0"));
        await git(identity, dir, ["read-tree", ...(from === "" ? ["--empty"] : [from])], { env });
        // `-f`: a file the repo ignores is as much in the way as any other.
        await git(identity, dir, ["add", "-A", "-f", `--pathspec-from-file=${list}`, "--pathspec-file-nul"], {
            env: { ...env, GIT_LITERAL_PATHSPECS: "1" },
        });
        const tree = await git(identity, dir, ["write-tree"], { env });
        const held = new Set(paths);
        if (!pathsOf(await git(identity, dir, [...DIFF, incoming, tree])).some((path) => held.has(path))) {
            return "";
        }
        return await git(identity, dir, [
            ...RUNNER_COMMITTER,
            "commit-tree",
            tree,
            ...(from === "" ? [] : ["-p", from]),
            "-m",
            "edits in the runner's mirror",
        ]);
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
};

const dropOldRescues = async (identity: RunnerIdentity, dir: string): Promise<void> => {
    const refs = (await git(identity, dir, ["for-each-ref", "--sort=-refname", "--format=%(refname)", RESCUE_PREFIX]))
        .split("\n")
        .filter((ref) => ref !== "");
    for (const ref of refs.slice(RESCUES_KEPT)) {
        await git(identity, dir, ["update-ref", "-d", ref]);
    }
};

const rescue = async (
    identity: RunnerIdentity,
    { repo, dir }: Mirror,
    paths: readonly string[],
    line: { readonly from: string; readonly incoming: string },
    say: SyncSay,
): Promise<void> => {
    if (paths.length === 0) {
        return;
    }
    try {
        const kept = await snapshot(identity, dir, paths, line.from, line.incoming);
        if (kept === "") {
            return;
        }
        const ref = `${RESCUE_PREFIX}${Date.now()}`;
        await git(identity, dir, ["update-ref", ref, kept]);
        say(`${repo}: kept uncommitted edits in the runner's copy under ${ref} before syncing`);
        await dropOldRescues(identity, dir);
    } catch (error) {
        // The copy moves on all the same: one odd file here must not end every turn sent to this runner.
        say(`${repo}: ${paths.length} files changed by hand in the runner's copy could not be kept (${errorMessage(error)})`);
    }
};

const isOwn = (repo: string, path: string): boolean => repo === ROOT_REPO && DEFINITION_SOURCES.includes(path);
const isDaemonState = (repo: string, path: string): boolean => repo === ROOT_REPO && path.startsWith(`${STATE_DIR}/`);

// The runner's own definition files as they stand, and what puts them back so: absent ones too, which it removed.
const ownFiles = async (dir: string, paths: readonly string[]): Promise<() => Promise<void>> => {
    const held = await Promise.all(paths.map(async (path) => ({ path, bytes: await readFile(join(dir, path)).catch(undefinedIfMissing) })));
    return async () => {
        for (const { path, bytes } of held) {
            const file = join(dir, path);
            if (bytes === undefined) {
                await rm(file, { force: true });
                continue;
            }
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, bytes);
        }
    };
};

/** Whether this repo's working dir is where the parent's main line as last fetched is, by its git dir's word and its link to it. */
export const standsOnParentMain = async (mirror: Mirror, standing: Standing): Promise<boolean> => onParentMain(standing) && (await isLinked(mirror));

/**
 * Moves one repo of the mirror onto the parent's main line as last fetched, whatever its working dir holds; false when
 * it was there already. `now` hears how far a big checkout is.
 */
export const moveMirror = async (identity: RunnerIdentity, mirror: Mirror, mainBranch: string, say: SyncSay, now: SyncNow): Promise<boolean> => {
    const { repo, dir, gitDir } = mirror;
    // Asked again here, under the locks a move holds: another conversation's pull may have moved it since.
    const standing = await standingIn(identity, gitDir, { mainBranch });
    const linked = await isLinked(mirror);
    if (linked && onParentMain(standing)) {
        return false;
    }
    if (!linked) {
        await linkWorkingDir(mirror, say);
    }
    const { parentMain: incoming, mirrored: from } = standing;
    const held = await heldHere(identity, dir, from, incoming);
    await rescue(
        identity,
        mirror,
        held.filter((path) => !isOwn(repo, path) && !isDaemonState(repo, path)),
        { from, incoming },
        say,
    );
    const putBack = await ownFiles(
        dir,
        held.filter((path) => isOwn(repo, path)),
    );
    try {
        // Onto the parent's own branch name, so the two converge rather than grow a second history; and whichever
        // conversation's checkout may stand on that branch, since this one is where it belongs. By commit, since the next
        // fetch may park a newer one while files are still being written.
        await git(identity, dir, [...CHECKOUT_WORKERS, "checkout", "-f", "--progress", "--ignore-other-worktrees", "-B", mainBranch, incoming], {
            onStderr: (chunk) => {
                const percent = filesWritten(chunk);
                if (percent !== undefined) {
                    now(`writing the files of ${repo} ${percent}%`);
                }
            },
        });
    } finally {
        await putBack();
    }
    await git(identity, dir, ["update-ref", MIRRORED_REF, incoming]);
    return true;
};

/**
 * The repositories here that the parent does not have (one it deleted, one it folded back into the repo around it, the
 * starter site an older build seeded here). `parentRepos` is the parent's whole list, absent from a parent older than it,
 * which then names none.
 */
export const foreignRepos = async (deps: Pick<RunnerSyncDeps, "workspaceRoot">, parentRepos: readonly string[] | undefined): Promise<string[]> => {
    if (parentRepos === undefined) {
        return [];
    }
    const theirs = new Set(parentRepos);
    return (await discoverRepos(deps.workspaceRoot)).filter((name) => !theirs.has(name));
};

/**
 * Takes one of them out of the mirror: work done in it would go nowhere, since no push names it. Its git dir stays on
 * /history, what a person edited there kept in it; the conversations that hold a checkout of it let it go as they do for
 * any repository that vanished (conversations/registry/vanished/vanished-repos.ts).
 */
export const retireRepo = async (identity: RunnerIdentity, mirror: Mirror, say: SyncSay): Promise<void> => {
    const { repo, dir, gitDir } = mirror;
    if (!(await isLinked(mirror))) {
        // Its history is in the folder itself (or another repo's), and would go with it.
        say(`${repo}: the parent has no such repository; left as it is here, since its git dir is its own`);
        return;
    }
    const head = await revParse(identity, dir, "HEAD");
    const edited = head === "" ? [] : pathsOf(await git(identity, dir, [...DIFF, head]));
    const untracked = pathsOf(await git(identity, dir, ["ls-files", "--others", "--exclude-standard", "-z"]));
    await rescue(identity, mirror, [...edited, ...untracked], { from: head, incoming: head === "" ? EMPTY_TREE : head }, say);
    await rm(dir, { recursive: true, force: true });
    // Moved from nothing if the parent has it again one day: with the line it was last fetched at still parked, that would
    // read as what is checked out (adoptMirrored), and every file as deleted by hand.
    await git(identity, gitDir, ["update-ref", "-d", MIRRORED_REF]);
    await git(identity, gitDir, ["update-ref", "-d", PARENT_MAIN_REF]);
    say(`${repo}: the parent has no such repository, so it is no longer part of the runner's copy`);
};
