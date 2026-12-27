import { type GitRunner, politeGit } from "@intentic/base/git";
import { AGENT_GIT_AUTHOR } from "../../git-identity.js";
import { parseRawRows, type RawRow } from "../changes/changes-porcelain.js";
import { isAncestor } from "../feed/ancestry.js";
import { identity, withPrivateIndex } from "../git.js";
import { GITLINK_MODE, submodulePaths } from "./gitlinks.js";

// THE SUBMODULES A CONVERSATION'S BRANCH SAYS IT DELETED, PUT BACK. Until 2026-12-21 retiring an idle checkout took a
// nested repository's folder away first and then committed what was left of the root checkout around it, the missing
// folder included, so the branch recorded the deletion of a submodule nobody touched (root-repo.ts commitWorktreeRemainder
// no longer does; gitlinks.ts checkoutPointers). The commit it left still reads as work past the last land: on 2026-12-22
// one sandbox held sixteen finished conversations offering to land nothing but that deletion, refused each time because
// the repository still stands in the tree, and a tree without it would have lost it.
//
// Told from a submodule taken out on purpose as checkoutPointers tells it: the branch's own `.gitmodules` still declares
// the path. Nothing already on the branch is rewritten; one commit on top records the pointers again.
//
// Until 2026-12-27 the same capture recorded the pointer of a nested repository the conversation had worked in, moved to
// the conversation's own commit there: a change no land writes, so its card kept asking for one. `restoreMovedGitlinks`
// puts that pointer back the same way.

// Whether the commit holds anything at the path.
const taken = async (main: string, tip: string, path: string, git: GitRunner): Promise<boolean> => (await git(main, ["ls-tree", "-z", tip, "--", path])).stdout !== "";

const named = (pointers: readonly Pick<RawRow, "path">[]): string => pointers.map(({ path }) => path).join(", ");

// The commit on top of `tip` that records each pointer at its `srcSha`.
const withGitlinks = (main: string, tip: string, pointers: readonly Pick<RawRow, "path" | "srcSha">[], message: string, git: GitRunner): Promise<string> =>
    withPrivateIndex(async (env) => {
        await git(main, ["read-tree", tip], env);
        for (const { path, srcSha } of pointers) {
            await git(main, ["update-index", "--add", "--cacheinfo", `${GITLINK_MODE},${srcSha},${path}`], env);
        }
        const tree = (await git(main, ["write-tree"], env)).stdout.trim();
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
    const message = `Agent: record ${named(lost)} again, whose checkout was gone when this work was put away`;
    await moveOnto(main, put, await withGitlinks(main, tip, lost, message, git), "submodules recorded again", git);
    return lost.map(({ path }) => path);
};

// Each pointer `to` records at another commit than `from` does, with where `from` has it (`srcSha`).
const movedBetween = async (main: string, from: string, to: string, git: GitRunner): Promise<RawRow[]> => {
    const { stdout } = await git(main, ["diff-tree", "-r", "--raw", "-z", "--no-renames", "--no-abbrev", "--diff-filter=M", from, to]);
    return parseRawRows(stdout).filter(({ srcMode, dstMode }) => srcMode === GITLINK_MODE && dstMode === GITLINK_MODE);
};

/**
 * Puts back, on top of a conversation's branch in the workspace root, each pointer the branch moved to the conversation's own
 * commit in the nested repository; answers their paths. `since` is the last land's tip, else `base`, the commit the branch
 * stands on: a pointer `base` has as the branch does was moved by the line under it, and stays. The caller holds what
 * restoreLostGitlinks asks.
 */
export const restoreMovedGitlinks = async (
    main: string,
    branch: string,
    { since, base }: { readonly since: string; readonly base: string },
    git: GitRunner = politeGit,
): Promise<readonly string[]> => {
    const put = await putAwayBranch(main, branch, git);
    if (put === undefined || put.tip === since) {
        return [];
    }
    const { tip } = put;
    const own = new Set((await movedBetween(main, base, tip, git)).map(({ path }) => path));
    if (own.size === 0) {
        return [];
    }
    // A last land from before the branch was moved onto `base` says where the pointers stood under the older line.
    const from = (await isAncestor(main, base, since, git)) ? since : base;
    const moved = (await movedBetween(main, from, tip, git)).filter(({ path }) => own.has(path));
    if (moved.length === 0) {
        return [];
    }
    const message = `Agent: leave ${named(moved)} where it was recorded, which only this work's own checkout had moved`;
    await moveOnto(main, put, await withGitlinks(main, tip, moved, message, git), "submodule pointers put back", git);
    return moved.map(({ path }) => path);
};
