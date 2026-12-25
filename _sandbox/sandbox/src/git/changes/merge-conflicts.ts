import { exitCodeOf, stdoutOf } from "@intentic/base/errors";
import { defaultGit, type GitRunner } from "@intentic/base/git";

/** The files a three-way merge of `tip` into `upstream` from `anchor` leaves conflicted; none when it merges clean.
 *  Nothing a checkout sees is written. Git exits 1 for a conflicted merge and higher for one it could not run, which
 *  throws. */
export const mergeConflicts = async (dir: string, anchor: string, upstream: string, tip: string, git: GitRunner = defaultGit): Promise<string[]> => {
    const args = ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", `--merge-base=${anchor}`, upstream, tip];
    try {
        await git(dir, args);
        return [];
    } catch (error) {
        const listed = stdoutOf(error);
        if (exitCodeOf(error) !== 1 || listed === undefined) {
            throw error;
        }
        // The merged tree's id first, then each conflicted path once.
        return [...new Set(listed.split("\0").slice(1).filter((path) => path !== ""))];
    }
};
