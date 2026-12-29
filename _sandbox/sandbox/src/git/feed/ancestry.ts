import { defaultGit, type GitRunner } from "@intentic/base/git";
import { gitdClient } from "../gitd-client.js";
import { keptBySha, readBySha } from "./by-sha.js";

// HOW COMMITS STAND TO EACH OTHER, asked of git as few times as the answers move. Every read of a conversation starts with
// where its branch left the main line, and the main line moves for all of them at once: each commit on it had the board
// ask a merge base and two trees for every conversation there was (2026-12-25: 33,900 git runs in 66 hours, for answers
// that nearly always came back as they were).

const lines = (stdout: string): string[] => stdout.split("\n").filter((line) => line !== "");

/** Whether `ancestor` is reachable from `descendant`; the one reading, so no two callers can disagree about what that means.
 *  A commit git cannot read is no ancestor of anything. */
export const isAncestor = async (dir: string, ancestor: string, descendant: string, git: GitRunner): Promise<boolean> => {
    // Every commit is its own ancestor; asking git costs a process to hear it.
    if (ancestor === descendant) {
        return true;
    }
    try {
        return await readBySha("is-ancestor", dir, [ancestor, descendant], git, async () => {
            if (git === defaultGit) {
                const fast = await gitdClient()?.isAncestor(dir, ancestor, descendant);
                if (fast !== undefined) {
                    return fast;
                }
            }
            try {
                await git(dir, ["merge-base", "--is-ancestor", ancestor, descendant]);
                return true;
            } catch (error) {
                // Exit 1 is git's "no"; anything else is no answer, and is asked again.
                if ((error as { code?: unknown }).code === 1) {
                    return false;
                }
                throw error;
            }
        });
        // as said above.
    } catch {
        return false;
    }
};

/** The commits `until` has that `since` does not. */
export const commitsBetween = (dir: string, since: string, until: string, git: GitRunner): Promise<string[]> =>
    readBySha("commits", dir, [since, until], git, async () => lines((await git(dir, ["rev-list", `${since}..${until}`])).stdout));

// Where each branch tip was last found to fork from a line, and what that line's tip was then. Asked of git again after an
// hour whatever it says, for what readBySha's own age is there for.
interface Fork {
    readonly line: string;
    readonly merged: string;
    readonly at: number;
}
const FORK_AGE_MS = 60 * 60_000;
const FORKS_KEPT = 4_000;
const forks = new Map<string, Fork>();

// Whether `tip` still forks from the line at the same commit now that the line stands at `line`. A merge base is the newest
// commit both sides reach, and all the line reaches now that it did not is what it gained: so it stands unless one of
// those is the branch's own. What the line gained is one reading for every branch, a branch's own commits one for every
// move of the line.
const forksWhereItDid = async (dir: string, fork: Fork, line: string, tip: string, git: GitRunner): Promise<boolean> => {
    if (Date.now() - fork.at >= FORK_AGE_MS || !(await isAncestor(dir, fork.line, line, git))) {
        return false;
    }
    if (fork.merged === tip) {
        return true;
    }
    const [gained, own] = await Promise.all([commitsBetween(dir, fork.line, line, git), commitsBetween(dir, fork.merged, tip, git)]);
    const mine = new Set(own);
    return !gained.some((commit) => mine.has(commit));
};

/** The newest commit the line at `line` and the branch at `tip` share; undefined for unrelated histories, or a commit git
 *  cannot read. */
export const mergeBaseOf = async (dir: string, line: string, tip: string, git: GitRunner): Promise<string | undefined> => {
    const read = async (): Promise<string> => {
        if (git === defaultGit) {
            const fast = await gitdClient()?.mergeBase(dir, line, tip);
            if (fast !== undefined) {
                return fast.base ?? "";
            }
        }
        return (await git(dir, ["merge-base", line, tip])).stdout.trim();
    };
    try {
        if (!keptBySha([line, tip], git)) {
            return (await read()) || undefined;
        }
        const merged = await readBySha("merge-base", dir, [line, tip], git, async () => {
            const key = `${dir}\u0000${tip}`;
            const fork = forks.get(key);
            const stands = fork !== undefined && (await forksWhereItDid(dir, fork, line, tip, git));
            const at = stands ? fork.at : Date.now();
            const found = stands ? fork.merged : await read();
            forks.delete(key);
            forks.set(key, { line, merged: found, at });
            const [oldest] = forks.keys();
            if (forks.size > FORKS_KEPT && oldest !== undefined) {
                forks.delete(oldest);
            }
            return found;
        });
        return merged === "" ? undefined : merged;
        // merge-base exits non-zero where the histories share no commit, which is the answer.
    } catch {
        return undefined;
    }
};

// The tree each commit holds, by its full name: the same in every repository that has it.
const TREES_KEPT = 8_000;
const trees = new Map<string, string>();

/** The tree each of `revs` holds, in their order, one git run for however many are not known yet. */
export const treesOf = async (dir: string, revs: readonly string[], git: GitRunner): Promise<string[]> => {
    const known = keptBySha(revs, git) ? new Map(revs.flatMap((rev) => (trees.has(rev) ? [[rev, trees.get(rev) ?? ""]] : []))) : new Map<string, string>();
    const asked = [...new Set(revs)].filter((rev) => !known.has(rev));
    if (asked.length > 0) {
        const fast = git === defaultGit ? await gitdClient()?.treesOf(dir, asked) : undefined;
        const found = fast ?? lines((await git(dir, ["rev-parse", ...asked.map((rev) => `${rev}^{tree}`)])).stdout);
        for (const [index, rev] of asked.entries()) {
            const tree = found[index];
            if (tree === undefined) {
                throw new Error(`git named no tree for ${rev}`);
            }
            known.set(rev, tree);
            if (keptBySha([rev], git)) {
                trees.set(rev, tree);
            }
        }
        for (const [oldest] of trees) {
            if (trees.size <= TREES_KEPT) {
                break;
            }
            trees.delete(oldest);
        }
    }
    return revs.map((rev) => known.get(rev) ?? "");
};
