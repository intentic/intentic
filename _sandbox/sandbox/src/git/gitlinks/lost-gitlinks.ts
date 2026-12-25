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

/**
 * Records again, on top of a conversation's branch, each submodule it lost since `since` while still declaring it;
 * answers their paths. The caller holds the repo's lock and knows no checkout stands on the branch, whose index and files
 * would otherwise be left behind its tip.
 */
export const restoreLostGitlinks = async (main: string, branch: string, since: string, git: GitRunner = politeGit): Promise<readonly string[]> => {
    // Live and parked (agent-refs.ts): a crash while parking can leave both, and both are moved.
    const listed = (await git(main, ["for-each-ref", "--format=%(objectname) %(refname)", `refs/heads/${branch}`, `refs/${branch}`])).stdout.split("\n").filter((line) => line !== "");
    const [tip, ...others] = new Set(listed.map((line) => line.slice(0, line.indexOf(" "))));
    if (tip === undefined || tip === since || others.length > 0) {
        return [];
    }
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
    const healed = await withGitlinks(main, tip, lost, git);
    for (const line of listed) {
        // Against the tip read above: a branch that moved meanwhile is left as it now stands.
        await git(main, ["update-ref", "-m", "submodules recorded again", line.slice(line.indexOf(" ") + 1), healed, tip]);
    }
    return lost.map(({ path }) => path);
};
