import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { GitRunner } from "@intentic/base/git";
import { mergeConflicts } from "../../git/changes/merge-conflicts.js";

/* WHETHER A RUNNING TURN CAN TAKE THE MAIN LINE IN WHERE BOTH CHANGED THE SAME FILE (sync.ts `clear`). Until 2026-12-25 one
   file in common held the turn back until its Stop. A quarter of main's commits touch the web app's message catalogs, so
   nearly every interface turn was held from the first of them on, while its real clashes grew: over 43 hours every one of
   the 13 conversations that ended a turn on a clash had been held before it, and of 24 live branches sharing a file with
   main, 16 merged clean. So git is asked, and three things still hold it back:
   - a file this turn wrote moments ago: agents edit by line number from what a shell printed, and main's lines would
     move the ones they are about to name;
   - a file whose merge keeps one side (`merge=derived` in .gitattributes): it would undo what this turn generated;
   - a file main added where the turn has one git does not track yet, which no merge of commits sees. */

// How long since the turn wrote a file before it is not being edited any more. Main took 182 commits in those 43 hours,
// and each asks again, so a file left alone goes in with one of the next.
const EDITED_LATELY_MS = 10 * 60_000;

const editedLately = async (worktree: string, paths: readonly string[], now: number): Promise<boolean> => {
    const written = await Promise.all(paths.map((path) => lstat(join(worktree, path)).catch(undefinedIfMissing)));
    return written.some((file) => file !== undefined && now - file.mtimeMs < EDITED_LATELY_MS);
};

const listed = (stdout: string): string[] => stdout.split("\0").filter((field) => field !== "");

// `check-attr -z` answers path, attribute, value for each path.
const mergedByDriver = async (worktree: string, paths: readonly string[], git: GitRunner): Promise<boolean> => {
    const fields = listed((await git(worktree, ["check-attr", "-z", "merge", "--", ...paths])).stdout);
    return fields.some((value, index) => index % 3 === 2 && value !== "unspecified");
};

const anyUntracked = async (worktree: string, paths: readonly string[], git: GitRunner): Promise<boolean> =>
    listed((await git(worktree, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...paths])).stdout).length > 0;

// The branch as it stands with its open edits, as a commit nothing refers to; its tip when nothing is open.
const asItStands = async (worktree: string, tip: string, git: GitRunner): Promise<string> => (await git(worktree, ["stash", "create"])).stdout.trim() || tip;

/** Whether what the main line moved under this turn (`overlap`, the files both changed since `anchor`) goes in without a
 *  clash and without moving a file the turn is working on. Anything that could not be asked holds it back. */
export const clearOfTurn = async (
    worktree: string,
    { anchor, head, tip, overlap }: { readonly anchor: string; readonly head: string; readonly tip: string; readonly overlap: readonly string[] },
    git: GitRunner,
    now: number = Date.now(),
): Promise<boolean> => {
    if (overlap.length === 0) {
        return true;
    }
    if (anchor === "" || (await editedLately(worktree, overlap, now))) {
        return false;
    }
    try {
        if ((await mergedByDriver(worktree, overlap, git)) || (await anyUntracked(worktree, overlap, git))) {
            return false;
        }
        return (await mergeConflicts(worktree, anchor, head, await asItStands(worktree, tip, git), git)).length === 0;
        // allow(silent-catch): held back as before, and the Stop's own rebase says what git could not do.
    } catch {
        return false;
    }
};
