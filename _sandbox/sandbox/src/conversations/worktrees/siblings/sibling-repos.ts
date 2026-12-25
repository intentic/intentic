import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { pathExists, writeFileAtomic } from "@intentic/base/fs";
import { gitDirOf } from "../../../store/git/git-dir.js";

/* A CONVERSATION IS CHECKED OUT ONLY WHERE IT WORKS (2026-12-25). Every conversation used to get a worktree of every
   workspace repository as it opened, a dozen `git worktree add` for work that nearly always touches one, on a disk
   dozens of conversations share. Now a turn whose view of /work is a mount namespace names what it works in (`targets`,
   worktrees.ts `ensure`), and only those repositories and the root are checked out. The rest are its SIBLINGS: the main
   checkout's own folders, mounted read-only where a checkout would stand (mount-table.ts), so all of the workspace
   reads as before and none of it can be written through. The first write into one gives it a checkout of its own while
   the turn runs (sibling-hooks.ts); from then on it is a repository like any other the conversation carries, and until
   then nothing that walks a conversation's repositories (sync, diff, land, retire, remove) meets it.

   Which repositories those are is written beside the conversation's overlay layers, since every view of the checkout is
   built from its directory alone (isolation.ts planFor): a turn's, a watch check's, one after a restart. Whatever cannot
   be read there is no sibling, which leaves an empty folder in the conversation's own root checkout, never main. */

const recordPath = (overlays: string): string => join(overlays, "siblings.list");

/** Writes down the repositories a conversation reads from the main checkout; none clears it. */
export const recordSiblings = async (overlays: string, repos: readonly string[]): Promise<void> => {
    if (repos.length === 0) {
        await rm(recordPath(overlays), { force: true });
        return;
    }
    await mkdir(overlays, { recursive: true });
    await writeFileAtomic(recordPath(overlays), `${repos.join("\n")}\n`);
};

export const recordedSiblings = async (overlays: string): Promise<readonly string[]> =>
    // allow(silent-catch): absent is the ordinary answer, and an unreadable record shows no siblings (above).
    (await readFile(recordPath(overlays), "utf8").catch(() => "")).split("\n").filter((repo) => repo !== "");

/** Which of these repositories have a checkout of the conversation's own on disk. */
export const checkedOut = async (worktree: string, repos: readonly string[]): Promise<string[]> => {
    const standing = await Promise.all(repos.map((repo) => pathExists(join(worktree, repo, ".git"))));
    return repos.filter((_, index) => standing[index]);
};

/**
 * The siblings a view of `worktree` mounts, each with the git directory to cover beside its tree: undefined where that
 * lives in the tree itself. One whose checkout stands by now is no sibling, nor one whose repository is gone, since a
 * mount with no source fails the whole view. Undefined for none.
 */
export const siblingsShown = async (view: { readonly root: string; readonly worktree: string; readonly overlays: string }): Promise<Map<string, string | undefined> | undefined> => {
    const recorded = await recordedSiblings(view.overlays);
    const own = new Set(await checkedOut(view.worktree, recorded));
    const shown = new Map<string, string | undefined>();
    for (const repo of recorded) {
        const main = join(view.root, repo);
        const gitDir = own.has(repo) ? undefined : await gitDirOf(main);
        if (gitDir !== undefined) {
            shown.set(repo, gitDir.startsWith(`${main}/`) ? undefined : gitDir);
        }
    }
    return shown.size === 0 ? undefined : shown;
};
