import { type GitRunner, politeGit } from "@intentic/base/git";
import { AGENT_GIT_AUTHOR } from "../../git-identity.js";
import { parseRawRows, type RawRow } from "../changes/changes-porcelain.js";
import { identity, withPrivateIndex } from "../git.js";
import { moveOnto, putAwayBranch } from "./lost-gitlinks.js";

// A SUBMODULE'S BRANCH THAT SAYS EVERY FILE WAS DELETED, PUT BACK. Until 2026-12-26 rebuilding a retired conversation left
// the checkout of a submodule without its files, and the sync before the turn committed that
// (conversations/worktrees/lifecycle/rebuilt-checkout.ts). The work is whole in the commit before, since retiring commits
// it first, but landing the branch would delete the repository.
//
// Told by whose commit it is, the daemon's own of what a checkout held, titled `Agent: ` and never one the conversation
// made itself, and by what it left: nothing, or only files the line it follows changed since the conversation began. That
// sync also moved the checkout onto the line's tip, which writes the files that changed there and none that did not, and a
// deletion of everything replays cleanly over a line that only added some. An agent clearing a repository out leaves files
// of its own, or ones older than itself. One that emptied it whole and left that to the daemon to commit reads the same
// and gets its files back too, which it can delete again; the other way round nobody could tell what the land took.
//
// Nothing on the branch is rewritten: one commit on top holds the files again.

/** Where a conversation's branch stands: the commit its last land left it at (else `base`), the commit of the line it
 *  follows that it sits on, and when the conversation began. */
export interface BranchStand {
    readonly since: string;
    readonly base: string;
    readonly startedAt: number;
}

const ABSENT = "000000";
const DIFF = ["diff-tree", "-r", "--raw", "-z", "--no-renames", "--no-abbrev"] as const;
const paths = (stdout: string): string[] => stdout.split("\0").filter((path) => path !== "");

// Whether every one of `left` came with the line the branch follows: changed there since the conversation began, and not by
// the conversation's own commits up to `before`.
const cameWithTheLine = async (main: string, left: readonly string[], before: string, { base, startedAt }: BranchStand, git: GitRunner): Promise<boolean> => {
    if (left.length === 0) {
        return true;
    }
    const since = `--since=${new Date(startedAt).toISOString()}`;
    const moved = new Set(paths((await git(main, ["log", "--first-parent", "--diff-merges=first-parent", since, "--format=", "--name-only", "-z", base])).stdout));
    if (!left.every((path) => moved.has(path))) {
        return false;
    }
    const own = new Set(paths((await git(main, ["diff", "--name-only", "--no-renames", "-z", base, before])).stdout));
    return !left.some((path) => own.has(path));
};

interface Emptying {
    readonly commit: string;
    readonly before: string;
    readonly lost: readonly RawRow[];
}

// The newest commit past the last land that says a checkout without its files was the conversation's work.
const emptyingOf = async (main: string, tip: string, stand: BranchStand, git: GitRunner): Promise<Emptying | undefined> => {
    const { stdout } = await git(main, ["log", "--first-parent", "-z", "--format=%H%n%ae%n%P%n%s", `${stand.since}..${tip}`]);
    for (const entry of paths(stdout)) {
        const [commit = "", author, before = "", subject = ""] = entry.trim().split("\n");
        // One parent, so what it deleted is said against one tree.
        if (author !== AGENT_GIT_AUTHOR.email || !subject.startsWith("Agent: ") || !/^[0-9a-f]+$/u.test(before)) {
            continue;
        }
        const lost = parseRawRows((await git(main, [...DIFF, before, commit])).stdout);
        if (lost.length === 0 || lost.some(({ dstMode }) => dstMode !== ABSENT)) {
            continue;
        }
        if (await cameWithTheLine(main, paths((await git(main, ["ls-tree", "-r", "-z", "--name-only", commit])).stdout), before, stand, git)) {
            return { commit, before, lost };
        }
    }
    return undefined;
};

// The tree the branch would hold without that commit: the one before it, with everything changed after it (`later`, each
// row's source the tip's side) on top.
const treeWithout = (main: string, before: string, later: readonly RawRow[], git: GitRunner): Promise<string> =>
    withPrivateIndex(async (env) => {
        await git(main, ["read-tree", before], env);
        for (const { path, srcMode, srcSha } of later) {
            await git(main, ["update-index", ...(srcMode === ABSENT ? ["--force-remove", "--", path] : ["--add", "--cacheinfo", `${srcMode},${srcSha},${path}`])], env);
        }
        return (await git(main, ["write-tree"], env)).stdout.trim();
    });

/**
 * Puts back, on top of a conversation's branch, the files a commit of an emptied checkout took from it; answers whether it
 * did. A branch where any of them is back already is left to whoever brought it. The caller holds the repo's lock and
 * knows no checkout stands on the branch, whose index and files would otherwise be left behind its tip.
 */
export const restoreEmptiedTree = async (main: string, branch: string, stand: BranchStand, git: GitRunner = politeGit): Promise<boolean> => {
    const put = await putAwayBranch(main, branch, git);
    if (put === undefined || put.tip === stand.since) {
        return false;
    }
    const emptying = await emptyingOf(main, put.tip, stand, git);
    if (emptying === undefined) {
        return false;
    }
    const later = parseRawRows((await git(main, [...DIFF, put.tip, emptying.commit])).stdout);
    const gone = new Set(emptying.lost.map(({ path }) => path));
    if (later.some(({ path }) => gone.has(path))) {
        return false;
    }
    const tree = await treeWithout(main, emptying.before, later, git);
    const message = "Agent: put back every file, which a rebuilt checkout was missing";
    const healed = (await git(main, [...identity(AGENT_GIT_AUTHOR), "commit-tree", tree, "-p", put.tip, "-m", message])).stdout.trim();
    await moveOnto(main, put, healed, "files of a rebuilt checkout put back", git);
    return true;
};
