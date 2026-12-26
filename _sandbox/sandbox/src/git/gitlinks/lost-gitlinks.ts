import { type GitRunner, politeGit } from "@intentic/base/git";
import { AGENT_GIT_AUTHOR } from "../../git-identity.js";
import { parseRawRows, type RawRow } from "../changes/changes-porcelain.js";
import { identity, withPrivateIndex } from "../git.js";
import { GITLINK_MODE, submodulePaths } from "./gitlinks.js";

// THE SUBMODULES A CONVERSATION'S BRANCH SAYS IT DELETED, PUT BACK. Until 2026-12-21 retiring an idle checkout took a
// nested repository's folder away first and then committed what was left of the root checkout around it, the missing
// folder included, so the branch recorded the deletion of a submodule nobody touched (root-repo.ts commitWorktreeRemainder
// no longer does; gitlinks.ts absentSubmodules). The commit it left still reads as work past the last land: on 2026-12-22
// one sandbox held sixteen finished conversations offering to land nothing but that deletion, refused each time because
// the repository still stands in the tree, and a tree without it would have lost it.
//
// Told from a submodule taken out on purpose as absentSubmodules tells it: the branch's own `.gitmodules` still declares
// the path. Nothing already on the branch is rewritten; one commit on top records the pointers again.

// Whether the commit holds anything at the path.
const taken = async (main: string, tip: string, path: string, git: GitRunner): Promise<boolean> => (await git(main, ["ls-tree", "-z", tip, "--", path])).stdout !== "";

const withGitlinks = (main: string, tip: string, lost: readonly RawRow[], git: GitRunner): Promise<string> =>
    withPrivateIndex(async (env) => {
        await git(main, ["read-tree", tip], env);
        for (const { path, srcSha } of lost) {
            await git(main, ["update-index", "--add", "--cacheinfo", `${GITLINK_MODE},${srcSha},${path}`], env);
        }
        const tree = (await git(main, ["write-tree"], env)).stdout.trim();
        const message = `Agent: record ${lost.map(({ path }) => path).join(", ")} again, whose checkout was gone when this work was put away`;
        return (await git(main, [...identity(AGENT_GIT_AUTHOR), "commit-tree", tree, "-p", tip, "-m", message])).stdout.trim();
    });

/** A put-away branch as its refs hold it: live and parked (agent-refs.ts), since a crash while parking can leave both. */
export interface PutAwayBranch {
    readonly tip: string;
    readonly refs: readonly string[];
}

/** Undefined for a branch that is gone, or whose two refs disagree on where it stands. */
export const putAwayBranch = async (main: string, branch: string, git: GitRunner): Promise<PutAwayBranch | undefined> => {
    const listed = (await git(main, ["for-each-ref", "--format=%(objectname) %(refname)", `refs/heads/${branch}`, `refs/${branch}`])).stdout.split("\n").filter((line) => line !== "");
    const [tip, ...others] = new Set(listed.map((line) => line.slice(0, line.indexOf(" "))));
    return tip === undefined || others.length > 0 ? undefined : { tip, refs: listed.map((line) => line.slice(line.indexOf(" ") + 1)) };
};

/** Moves every ref of the branch on to `healed`, against the tip read before: one that moved meanwhile stays as it now stands. */
export const moveOnto = async (main: string, { tip, refs }: PutAwayBranch, healed: string, why: string, git: GitRunner): Promise<void> => {
    for (const ref of refs) {
        await git(main, ["update-ref", "-m", why, ref, healed, tip]);
    }
};

/**
 * Records again, on top of a conversation's branch, each submodule it lost since `since` while still declaring it;
 * answers their paths. The caller holds the repo's lock and knows no checkout stands on the branch, whose index and files
 * would otherwise be left behind its tip.
 */
export const restoreLostGitlinks = async (main: string, branch: string, since: string, git: GitRunner = politeGit): Promise<readonly string[]> => {
    const put = await putAwayBranch(main, branch, git);
    if (put === undefined || put.tip === since) {
        return [];
    }
    const { tip } = put;
    const { stdout } = await git(main, ["diff-tree", "-r", "--raw", "-z", "--no-renames", "--no-abbrev", "--diff-filter=D", since, tip]);
    const dropped = parseRawRows(stdout).filter(({ srcMode }) => srcMode === GITLINK_MODE);
    // A branch that took the `.gitmodules` away with them meant it.
    if (dropped.length === 0 || !(await taken(main, tip, ".gitmodules", git))) {
        return [];
    }
    const declared = await submodulePaths(main, git, `${tip}:.gitmodules`);
    const lost: RawRow[] = [];
    for (const gitlink of dropped) {
        // Files that took the submodule's place are the conversation's own, and no gitlink stands beside them.
        if (declared.has(gitlink.path) && !(await taken(main, tip, gitlink.path, git))) {
            lost.push(gitlink);
        }
    }
    if (lost.length === 0) {
        return [];
    }
    await moveOnto(main, put, await withGitlinks(main, tip, lost, git), "submodules recorded again", git);
    return lost.map(({ path }) => path);
};
