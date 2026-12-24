import { copyFile, cp, lstat, mkdir, readdir, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import type { Stats } from "node:fs";
import { dirname, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { mapPool } from "@intentic/base/async";
import { defaultGit, GIT_DURABILITY_CONFIG, type GitRunner, persistGitDurability } from "@intentic/base/git";
import type { Logger } from "pino";
import { gitDirOf } from "../../store/git/git-dir.js";
import { freeGitDirFor } from "../../workspace/layout/git-dir-owners.js";
import { repoGitDir } from "../../workspace/layout/git-layout.js";
import { discoverRepos } from "../../workspace/layout/repo-discovery.js";
import { repointLinkedCheckouts } from "../../workspace/layout/worktree-links.js";
import type { WorkspacePaths } from "../../workspace/workspace.js";

// No git dir lives under /work, so an isolated turn's worktree can stand in for the whole workspace root. Converges
// every repo onto this shape on each boot, and a repo that joins later before its first checkout (convergeJoinedRepo);
// a repo already converged costs nothing.

// Shape of this repo's `.git`: a file is already the target shape, a dir must move; anything else (missing, dangling
// symlink) is not handled here.
const gitEntryKind = async (repoDir: string): Promise<"dir" | "file" | undefined> => {
    const stats = await lstat(join(repoDir, ".git")).catch(undefinedIfMissing);
    if (stats === undefined) {
        return undefined;
    }
    return stats.isDirectory() ? "dir" : "file";
};

// `core.worktree` is an absolute path shared by every worktree; pinned to /work/<repo> it would misdirect an isolated
// turn's own worktree to the main checkout. Unset, git resolves the worktree relative to the caller instead.
const unpinWorktree = async (repoDir: string, git: GitRunner): Promise<void> => {
    // Exit 5 is the key already absent, the steady state; any other failure leaves the pin in place.
    await git(repoDir, ["config", "--unset", "core.worktree"]).catch((error: unknown) => {
        if ((error as { code?: unknown }).code !== 5) {
            throw error;
        }
    });
};

// core.bare lives in the git dir's shared config: true blocks the main checkout while linked worktrees still work,
// which hides it. Every repo here has a real directory, so `false` is always correct here.
const unbare = async (repoDir: string, git: GitRunner): Promise<void> => {
    // Exit 1 is the key absent, which already matches the default (false).
    const current = await git(repoDir, ["config", "--get", "core.bare"]).catch((error: unknown) => {
        if ((error as { code?: unknown }).code !== 1) {
            throw error;
        }
        return undefined;
    });
    if (current?.stdout.trim() !== "true") {
        return;
    }
    await git(repoDir, ["config", "core.bare", "false"]);
};

// GIT_GLOBAL_ARGS' core.fileMode=false written into the shared config, where init/clone put `true` on Linux: a terminal's
// git must read the tree as the daemon does, or a synced executable bit is an edit only it sees and it refuses to pull.
// `--local`, since the daemon's own `-c` would otherwise answer the read.
export const ignoreFileMode = async (repoDir: string, git: GitRunner = defaultGit): Promise<void> => {
    const current = await git(repoDir, ["config", "--local", "--get", "core.fileMode"]).catch(() => undefined);
    if (current?.stdout.trim() === "false") {
        return;
    }
    await git(repoDir, ["config", "--local", "core.fileMode", "false"]);
};

// Worktree records are the daemon's to drop (conversations/worktrees/worktrees.ts), never gc's: auto-gc runs `worktree
// prune --expire`, and in the privacy jail every other conversation's checkout reads as missing, so a record old enough
// would go with a live conversation still standing on it (workspace/layout/worktree-links.ts).
const keepWorktreeRecords = async (repoDir: string, git: GitRunner = defaultGit): Promise<void> => {
    // allow(silent-catch): `config --get` exits 1 for a key nobody set, which is the answer "not set yet".
    const current = await git(repoDir, ["config", "--local", "--get", "gc.worktreePruneExpire"]).catch(() => undefined);
    if (current?.stdout.trim() === "never") {
        return;
    }
    await git(repoDir, ["config", "--local", "gc.worktreePruneExpire", "never"]);
};

// What a repository's shared config says on every repo here once ignoreFileMode, keepWorktreeRecords and
// persistGitDurability have run on it.
const SHARED_CONFIG: readonly (readonly [key: string, value: string])[] = [
    ["core.fileMode", "false"],
    ["gc.worktreePruneExpire", "never"],
    ...GIT_DURABILITY_CONFIG,
];

interface ConfigEntry {
    // Where git read it: `local` is the shared config, `command` the daemon's own `-c`, the rest the machine's.
    readonly scope: string;
    // As git prints it: section and name in lower case.
    readonly key: string;
    readonly value: string;
}

// `git config --show-scope -z --list` prints `<scope>\0<key>\n<value>\0`, a key set with no value without its newline.
const configEntries = (stdout: string): readonly ConfigEntry[] => {
    const fields = stdout.split("\0");
    return Array.from({ length: Math.floor(fields.length / 2) }, (_, at) => {
        const [scope = "", setting = ""] = fields.slice(at * 2);
        const newline = setting.indexOf("\n");
        return newline === -1 ? { scope, key: setting, value: "" } : { scope, key: setting.slice(0, newline), value: setting.slice(newline + 1) };
    });
};

// Every setting git reads in this repository, by one process; undefined where git could not say, which leaves each pass
// to ask for its own key and report its own failure. Includes are left out, as they are when `--local` names the file.
const readConfig = async (repoDir: string, git: GitRunner): Promise<readonly ConfigEntry[] | undefined> =>
    // allow(silent-catch): the caller runs every pass where this answers nothing, and each says what it could not do.
    git(repoDir, ["config", "--no-includes", "--show-scope", "-z", "--list"]).then(({ stdout }) => configEntries(stdout), () => undefined);

const lastValue = (entries: readonly ConfigEntry[], key: string): string | undefined => entries.findLast((entry) => entry.key === key.toLowerCase())?.value;

const sharedConfigHeld = (entries: readonly ConfigEntry[]): boolean => {
    const local = entries.filter(({ scope }) => scope === "local");
    return SHARED_CONFIG.every(([key, value]) => lastValue(local, key) === value);
};

// Whether the repository's config already says all five passes of convergeConfig: no pin, not bare, the shared settings held.
const configConverged = (entries: readonly ConfigEntry[]): boolean =>
    sharedConfigHeld(entries) &&
    !entries.some(({ scope, key }) => scope === "local" && key === "core.worktree") &&
    lastValue(entries, "core.bare") !== "true";

/**
 * The settings a repository's shared config must carry, for the workspace's own repository (root-repo.ts). One read where
 * they are all there, which is every boot but the first.
 */
export const convergeSharedConfig = async (repoDir: string, git: GitRunner = defaultGit): Promise<void> => {
    const entries = await readConfig(repoDir, git);
    if (entries !== undefined && sharedConfigHeld(entries)) {
        return;
    }
    await ignoreFileMode(repoDir, git);
    await keepWorktreeRecords(repoDir, git);
    await persistGitDurability(repoDir, git);
};

// Where an in-tree git dir waits while its copy is brought level, beside the checkout it belongs to (same mount, so the
// rename in and back out is atomic). Found on a later pass, it says a relocation was cut short (recoverAside).
const ASIDE = ".git-relocating";

// Paths git names by their content (loose objects, packs, LFS objects): one already present at the same size is the
// same file. Everything else in a git dir (refs, HEAD, index, logs, config) can be rewritten in place.
const IMMUTABLE = /(^|\/)objects\/(?!info\/)/u;

// One link in `to` made to read as `from`'s does.
const syncLink = async (src: string, dst: string, have: Stats | undefined): Promise<void> => {
    const link = await readlink(src);
    if (have?.isSymbolicLink() === true && (await readlink(dst)) === link) {
        return;
    }
    await rm(dst, { recursive: true, force: true });
    await symlink(link, dst);
};

// One file in `to` made to read as `from`'s does; an object already there at its size is that object.
const syncFile = async (src: string, dst: string, path: string, want: Stats, have: Stats | undefined): Promise<void> => {
    if (IMMUTABLE.test(path) && have?.isFile() === true && have.size === want.size) {
        return;
    }
    if (have?.isDirectory() === true) {
        await rm(dst, { recursive: true, force: true });
    }
    await copyFile(src, dst);
};

// Brings `to`, a copy of `from` made while the repo was live, level with it: what was written since (a commit's
// objects and ref, the index) is copied again and what went (a lock released, refs packed) is removed. The object store
// is a walk of stats rather than a second copy.
const syncTree = async (from: string, to: string, rel = ""): Promise<void> => {
    const source = await readdir(from, { withFileTypes: true });
    const names = new Set(source.map((entry) => entry.name));
    const stale = ((await readdir(to).catch(undefinedIfMissing)) ?? []).filter((name) => !names.has(name));
    await Promise.all(stale.map((name) => rm(join(to, name), { recursive: true, force: true })));
    for (const entry of source) {
        const src = join(from, entry.name);
        const dst = join(to, entry.name);
        const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
        const [want, have] = await Promise.all([lstat(src), lstat(dst).catch(undefinedIfMissing)]);
        if (!want.isDirectory()) {
            await (want.isSymbolicLink() ? syncLink(src, dst, have) : syncFile(src, dst, path, want, have));
            continue;
        }
        if (have?.isDirectory() !== true) {
            await rm(dst, { force: true });
            await mkdir(dst);
        }
        await syncTree(src, dst, path);
    }
};

// Whether a repo has a git dir to move or an unfinished move to settle; two lstats, and no for every repo already converged.
const relocationDue = async (repoDir: string): Promise<boolean> => {
    const [kind, aside] = await Promise.all([gitEntryKind(repoDir), lstat(join(repoDir, ASIDE)).catch(undefinedIfMissing)]);
    return kind === "dir" || aside !== undefined;
};

// A relocation the daemon did not live to finish: the copy already took the pointer's place (only the aside is left
// to drop), or it did not, and the original goes back under its own name.
const recoverAside = async (repoDir: string, repo: string, logger: Logger): Promise<void> => {
    const aside = join(repoDir, ASIDE);
    if ((await lstat(aside).catch(undefinedIfMissing)) === undefined) {
        return;
    }
    const entry = join(repoDir, ".git");
    const kind = await gitEntryKind(repoDir);
    // Beside an in-tree git dir it is nothing this module set aside, so it is not this module's to remove or restore.
    if (kind === "dir") {
        logger.warn({ repo, aside }, "git dirs: a stray aside beside an in-tree git dir, left as it is");
        return;
    }
    // The copy already renamed into place: the pointer resolves, and only the aside is left to drop.
    if (kind === "file" && (await gitDirOf(repoDir)) !== undefined) {
        await rm(aside, { recursive: true, force: true });
        return;
    }
    await rm(entry, { force: true });
    await rename(aside, entry);
    logger.warn({ repo }, "git dirs: an interrupted relocation was undone, the repo has its in-tree git dir back");
};


// Moves the repo's in-tree git dir to /history/gits/<repo>, safe while git is writing in it (the daemon calls this at
// runtime too, for a repo that joined after boot). Copies first while the repo is live, then sets the original aside
// and puts the pointer in its place (a git started now fails "not a git repository" rather than writing to a dir about
// to go, or walking up into the root repo), brings the copy level with whatever landed during the copy, and renames it
// into place. A failure before that rename puts the original back untouched.
const relocateOne = async (repo: string, repos: readonly string[], workspace: WorkspacePaths, historyRoot: string, logger: Logger, git: GitRunner): Promise<void> => {
    const repoDir = join(workspace.root, repo);
    if (!(await relocationDue(repoDir))) {
        return;
    }
    await recoverAside(repoDir, repo, logger);
    if ((await gitEntryKind(repoDir)) !== "dir") {
        return;
    }
    const target = repoGitDir(historyRoot, repo);
    // A dir an earlier folder of this name left (the repo was deleted and cloned again) goes to the trash when nothing
    // leads to it any more; one another checkout still uses stays, and this repo keeps its in-tree git dir.
    const user = await freeGitDirFor({ workspaceRoot: workspace.root, historyRoot, logger }, repos, repo);
    if (user !== undefined || (await lstat(target).catch(undefinedIfMissing)) !== undefined) {
        logger.warn({ repo, target, user }, "git dirs: target already occupied, repo left with an in-tree git dir");
        return;
    }
    const entry = join(repoDir, ".git");
    const aside = join(repoDir, ASIDE);
    // Copied, not renamed: /work and /history are separate mounts (rename fails EXDEV). Staged in the trash on the
    // target's own mount, so the last step is an atomic rename and a crash leaves only something the sweep reclaims.
    const staging = join(historyRoot, "trash", `${encodeURIComponent(repo)}-relocating-${Date.now()}`);
    await mkdir(dirname(staging), { recursive: true });
    await mkdir(dirname(target), { recursive: true });
    try {
        // `dereference: false` preserves git's own symlinks.
        await cp(entry, staging, { recursive: true, dereference: false });
        await rename(entry, aside);
        try {
            await writeFile(entry, `gitdir: ${target}\n`);
            await syncTree(aside, staging);
            await rename(staging, target);
        } catch (error) {
            await rm(entry, { force: true });
            await rename(aside, entry);
            throw error;
        }
    } finally {
        await rm(staging, { recursive: true, force: true });
    }
    await rm(aside, { recursive: true, force: true }).catch((err) =>
        logger.warn({ err, repo }, "git dirs: could not remove the old in-tree git dir"),
    );
    // Each linked checkout re-pointed by hand, never by `worktree repair`, which would also rewrite a shared checkout a
    // worktree's record names (workspace/layout/worktree-links.ts).
    await repointLinkedCheckouts(target, [workspace.root, repoDir], logger, repo);
    logger.info({ repo, target }, "git dirs: relocated in-tree git dir off the workspace root");
};

const relocate = async (
    repo: string,
    repos: readonly string[],
    workspace: WorkspacePaths,
    historyRoot: string,
    logger: Logger,
    git: GitRunner,
): Promise<void> => {
    await relocateOne(repo, repos, workspace, historyRoot, logger, git).catch((err) =>
        logger.warn({ err, repo }, "git dirs: relocation failed, repo keeps its in-tree git dir"),
    );
};

// One repo's config brought to the shape below: one read where it is there already, else every pass. Best-effort: each
// pass's failure is said and costs only that pass.
const convergeConfig = async (repo: string, workspace: WorkspacePaths, logger: Logger, git: GitRunner): Promise<void> => {
    const entries = await readConfig(join(workspace.root, repo), git);
    if (entries !== undefined && configConverged(entries)) {
        return;
    }
    await unpinWorktree(join(workspace.root, repo), git).catch((err) =>
        logger.warn({ err, repo }, "git dirs: could not unpin core.worktree, an isolated turn's checkout may resolve to the main one"),
    );
    await unbare(join(workspace.root, repo), git).catch((err) =>
        logger.warn({ err, repo }, "git dirs: could not clear core.bare, the main checkout stays unreadable to git"),
    );
    await ignoreFileMode(join(workspace.root, repo), git).catch((err) =>
        logger.warn({ err, repo }, "git dirs: could not persist core.fileMode=false, a terminal's git may see mode-only edits"),
    );
    await keepWorktreeRecords(join(workspace.root, repo), git).catch((err) =>
        logger.warn({ err, repo }, "git dirs: could not set gc.worktreePruneExpire, auto-gc may prune a live conversation's record"),
    );
    await persistGitDurability(join(workspace.root, repo), git).catch((err) =>
        logger.warn({ err, repo }, "git dirs: could not persist core.fsync, a terminal's git writes may not survive a host crash"),
    );
};

// A repo that appeared after boot (`git init`, `git clone`, a copy) converged as boot would have, before a conversation
// links a checkout to it: a worktree added over an in-tree git dir records `/work/<repo>/.git/worktrees/...`, which
// names nothing inside an isolated turn. The caller holds the repo's lock, so none of the daemon's own git runs in it
// meanwhile. A single lstat for a repo already converged.
export const convergeJoinedRepo = async (
    workspace: WorkspacePaths,
    historyRoot: string,
    logger: Logger,
    repo: string,
    git: GitRunner = defaultGit,
): Promise<void> => {
    if (repo === "root") {
        return;
    }
    const repoDir = join(workspace.root, repo);
    if (!(await relocationDue(repoDir))) {
        return;
    }
    await relocate(repo, await discoverRepos(workspace.root), workspace, historyRoot, logger, git);
    await convergeConfig(repo, workspace, logger, git);
};

// How many repositories' configs are read at once: each is one short git process.
const CONFIGS_AT_ONCE = 8;

// Converges every repo onto an out-of-tree git dir, unpinned, non-bare, mode-blind, and syncing its writes to disk. Best-effort: one repo's failure
// costs only its own isolation, never the boot; repairs run on every repo so a stale pin can't persist.
export const ensureRepoGitDirs = async (
    workspace: WorkspacePaths,
    historyRoot: string,
    logger: Logger,
    git: GitRunner = defaultGit,
): Promise<void> => {
    const repos = await discoverRepos(workspace.root);
    // One at a time: a move asks which other repo still uses the place it goes to.
    for (const repo of repos) {
        await relocate(repo, repos, workspace, historyRoot, logger, git);
    }
    await mapPool(repos, CONFIGS_AT_ONCE, (repo) => convergeConfig(repo, workspace, logger, git));
};
