import { cp, lstat, mkdir, readdir, readFile, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isInside } from "@intentic/base/contained";
import { errnoCode, undefinedIfMissing } from "@intentic/base/errors";
import { pathExists } from "@intentic/base/fs";
import type { GitRunner } from "@intentic/base/git";
import { gitDirOf } from "../../store/git/git-dir.js";
import { submoduleNames } from "./gitlinks.js";
import { placedCommit } from "./placed-submodule.js";
import { isPlaceName, standsInside } from "./submodule-place.js";

// A SUBMODULE A TURN MADE ITSELF (2026-12-30). `git submodule add` in a turn puts the new repository's git dir under the
// checkout's own admin dir, and leaves two paths between it and the folder that lead there only as the turn sees it: with
// its checkout at /work. The daemon sees the checkout under /history/worktrees, where the pointer leads nowhere, and every
// git command of the daemon's in the whole repository then failed ("not a git repository"): what the turn had done there
// was neither saved nor landed. The path back is worse: it names the folder at /work, which here is the main checkout's.
//
// So the git dir is moved into the submodule's folder, where those the sandbox puts into a checkout have theirs, and which a
// turn's jail seals (git/jail-guard.ts). It needs neither path there.
//
// Its config is the turn's to write until then, and git runs programs a config names. Only the settings that say what the
// repository is are kept.

const KEPT_SETTINGS =
    /^(?:core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|symlinks|sparsecheckout|sparsecheckoutcone)|extensions\.(?:objectformat|refstorage|partialclone)|remote\..+\.(?:url|pushurl|fetch|promisor|partialclonefilter)|branch\..+\.(?:remote|merge)|user\.(?:name|email))$/u;

const cleanConfig = async (cwd: string, gitDir: string, git: GitRunner): Promise<void> => {
    const config = join(gitDir, "config");
    const { stdout } = await git(cwd, ["config", "-f", config, "--no-includes", "--name-only", "-z", "--list"]);
    for (const key of new Set(stdout.split("\0").filter((each) => each !== ""))) {
        if (!KEPT_SETTINGS.test(key)) {
            await git(cwd, ["config", "-f", config, "--unset-all", key]);
        }
    }
};

/** A folder moved to a place nothing stands at, across filesystems too. */
export const moveFolder = async (from: string, to: string): Promise<void> => {
    await mkdir(dirname(to), { recursive: true });
    try {
        await rename(from, to);
    } catch (error) {
        if (errnoCode(error) !== "EXDEV") {
            throw error;
        }
        await cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
        await rm(from, { recursive: true, force: true });
    }
};

// Where git puts the git dir of a submodule of a linked checkout, as a turn's pointer names it, whatever its root is there.
const UNDER_ADMIN_DIR = /\/worktrees\/([^/]+)\/(modules\/.+)$/u;

// What a submodule's folder says of its git dir's place below the checkout's admin dir: its pointer's word, or, for files
// with no `.git` beside them, which a restart between the two halves of a move leaves, its name's (`unmoved`).
const belowAdminDir = async (admin: string, target: string, unmoved: string | undefined): Promise<string | undefined> => {
    const entry = await lstat(join(target, ".git")).catch(undefinedIfMissing);
    if (entry === undefined) {
        return unmoved !== undefined && (await readdir(target)).length > 0 ? `modules/${unmoved}` : undefined;
    }
    const named = entry.isFile() ? UNDER_ADMIN_DIR.exec((await readFile(join(target, ".git"), "utf8")).trim()) : undefined;
    return named?.[1] === basename(admin) ? named?.[2] : undefined;
};

// The git dir a turn made for the submodule at `target`, where it is not the folder's own `.git` yet.
const madeFor = async (checkout: string, admin: string, target: string, unmoved: string | undefined): Promise<string | undefined> => {
    // One added inside a submodule has its git dir in that one's, in the checkout as well.
    const pointed = await gitDirOf(target);
    if (pointed !== undefined) {
        return pointed !== join(target, ".git") && isInside(await realpath(checkout), await realpath(pointed)) ? pointed : undefined;
    }
    const below = await belowAdminDir(admin, target, unmoved);
    if (below === undefined || !isPlaceName(below) || !(await pathExists(join(admin, below, "HEAD")))) {
        return undefined;
    }
    const made = join(admin, below);
    // A folder on the way a turn put a link in the place of is not the checkout's own.
    return (await lstat(made)).isDirectory() && isInside(await realpath(admin), await realpath(made)) ? made : undefined;
};

const adoptOne = async (checkout: string, admin: string, target: string, unmoved: string | undefined, git: GitRunner): Promise<void> => {
    const made = await madeFor(checkout, admin, target, unmoved);
    const gitDir = join(target, ".git");
    if (made !== undefined) {
        await cleanConfig(checkout, made, git);
        await rm(gitDir, { force: true });
        await moveFolder(made, gitDir);
        return;
    }
    // One cloned into its folder is where it belongs already; one put there was the sandbox's to configure.
    if ((await lstat(gitDir).catch(undefinedIfMissing))?.isDirectory() === true && (await placedCommit(target)) === undefined) {
        await cleanConfig(checkout, gitDir, git);
    }
};

/**
 * Makes each submodule a turn added or fetched in its checkout readable from outside the turn. Asked before anything runs
 * git in a conversation's checkout to save or remove it; costs one look at the disk where there is no `.gitmodules`.
 */
export const adoptSubmodules = async (checkout: string, git: GitRunner): Promise<void> => {
    const admin = await gitDirOf(checkout);
    if (admin === undefined) {
        return;
    }
    const within = async (rel: string): Promise<void> => {
        const file = join(checkout, rel, ".gitmodules");
        if (!(await pathExists(file))) {
            return;
        }
        for (const [path, name] of await submoduleNames(checkout, git, { file })) {
            const inner = join(rel, path);
            const target = join(checkout, inner);
            if (!(await standsInside(checkout, inner)) || (await lstat(target).catch(undefinedIfMissing))?.isDirectory() !== true) {
                continue;
            }
            // The innermost first: its git dir lies in the one around it, which moves next.
            await within(inner);
            await adoptOne(checkout, admin, target, rel === "" ? name : undefined, git);
        }
    };
    await within("");
};
