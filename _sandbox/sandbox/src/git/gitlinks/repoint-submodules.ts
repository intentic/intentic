import { lstat, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { pathExists, writeFileAtomic } from "@intentic/base/fs";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { Logger } from "pino";
import { gitDirOf } from "../../store/git/git-dir.js";
import { submodulePaths } from "./gitlinks.js";

// A SUBMODULE'S POINTER AFTER ITS REPOSITORY'S GIT DIR MOVED. `git clone --recurse-submodules` leaves the submodule's git
// dir inside the repository's and a relative pointer to it in the submodule's folder (`../../.git/modules/libs/lib`).
// Moved to /history/gits (git/remote/repo-git-dirs.ts), the repository's `.git` is a file, so that path leads nowhere:
// every git command in the submodule failed, and `git status` in the repository around it too (2026-12-30).

// The place below the repository's own git dir such a pointer names, whoever's submodule of a submodule it is.
const BELOW_GIT_DIR = /(?:^|\/)\.git\/(modules\/.+)$/u;

const repointOne = async (submodule: string, gitDir: string, git: GitRunner): Promise<boolean> => {
    const entry = join(submodule, ".git");
    if ((await lstat(entry).catch(undefinedIfMissing))?.isFile() !== true || (await gitDirOf(submodule)) !== undefined) {
        return false;
    }
    const named = (await readFile(entry, "utf8")).match(/^gitdir:\s*(.+)$/mu)?.[1]?.trim();
    const below = named === undefined ? undefined : BELOW_GIT_DIR.exec(named)?.[1];
    if (below === undefined || below.split("/").includes("..") || !(await pathExists(join(gitDir, below, "HEAD")))) {
        return false;
    }
    const moved = join(gitDir, below);
    // The way back first: with the pointer right and this wrong, git would work in another folder.
    await git(gitDir, ["config", "-f", join(moved, "config"), "core.worktree", relative(moved, submodule)]);
    await writeFileAtomic(entry, `gitdir: ${moved}\n`);
    return true;
};

/** Points each submodule under `repoDir` whose pointer leads nowhere at its git dir's place in the repository's own. Never throws. */
export const repointSubmodules = async (repoDir: string, logger: Pick<Logger, "info" | "warn">, repo: string, git: GitRunner = defaultGit): Promise<void> => {
    const gitDir = await gitDirOf(repoDir);
    const within = async (dir: string): Promise<void> => {
        if (gitDir === undefined || !(await pathExists(join(dir, ".gitmodules")))) {
            return;
        }
        for (const path of await submodulePaths(dir, git)) {
            const submodule = join(dir, path);
            if (await repointOne(submodule, gitDir, git)) {
                logger.info({ repo, submodule }, "git dirs: a submodule pointed at its repository's old git dir, pointed at the new one");
            }
            await within(submodule);
        }
    };
    try {
        await within(repoDir);
    } catch (err) {
        logger.warn({ err, repo }, "git dirs: a repository's submodules could not be pointed at its git dir");
    }
};
