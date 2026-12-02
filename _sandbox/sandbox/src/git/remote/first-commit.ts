import { readdir } from "node:fs/promises";
import { undefinedIfMissing } from "@intentic/base/errors";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { AGENT_GIT_AUTHOR } from "../../git-identity.js";
import { headSha } from "../changes/changes.js";

// A REPOSITORY WITH NOTHING IN IT, GIVEN A COMMIT TO BRANCH FROM. A clone of an empty remote (a project just made on
// GitLab or GitHub) arrives with an unborn HEAD, and a conversation's checkout is cut from HEAD
// (conversations/worktrees/worktrees.ts composableHead): with nothing to branch from, the repository stayed out of every
// checkout and agents were told to stop, until the owner committed something by hand. "Start a new repo" and a project
// folder already take a first commit of their own (workspace.routes.ts createRepo, project-repo.ts); this is the same for
// a repository that arrived any other way, a clone in the Workspace panel or one run in a terminal.
//
// Only when the folder holds nothing but `.git`: a `git init` over files is the owner's first commit to compose, and
// committing it for them would be presumption. The commit is empty and made from the empty tree rather than the index,
// so anything staged stays staged, and `update-ref` with an empty old value refuses if HEAD was born meanwhile, so two
// callers racing leave one commit.

const firstCommitSubject = (repo: string): string => `Start ${repo}`;

// Whether `dir` holds nothing but its `.git`. A folder that is gone holds nothing to commit either, but is no repository
// to give a commit, so it reads as not empty.
const holdsOnlyGit = async (dir: string): Promise<boolean> => {
    const entries = await readdir(dir).catch(undefinedIfMissing);
    return entries !== undefined && entries.every((name) => name === ".git");
};

/** Whether the repository at `dir` has no commit and nothing in its folder: one `bornIfEmpty` would give a commit. */
export const isEmptyUnborn = async (dir: string, git: GitRunner = defaultGit): Promise<boolean> =>
    (await headSha(dir, git)) === undefined && (await holdsOnlyGit(dir));

/**
 * Gives an empty, commit-less repository its first commit, an empty one, on whatever branch HEAD names (the remote's
 * default for a clone). Answers whether it did; a repository with a commit, or files of its own, is left alone.
 */
export const bornIfEmpty = async (dir: string, repo: string, git: GitRunner = defaultGit): Promise<boolean> => {
    if (!(await isEmptyUnborn(dir, git))) {
        return false;
    }
    const identity = ["-c", `user.name=${AGENT_GIT_AUTHOR.name}`, "-c", `user.email=${AGENT_GIT_AUTHOR.email}`];
    // `/dev/null` as the tree's content: the empty tree in the repository's own object format, sha1 or sha256.
    const tree = (await git(dir, ["hash-object", "-w", "-t", "tree", "/dev/null"])).stdout.trim();
    const commit = (await git(dir, [...identity, "commit-tree", tree, "-m", firstCommitSubject(repo)])).stdout.trim();
    try {
        await git(dir, ["update-ref", "-m", "intentic: first commit of an empty repository", "HEAD", commit, ""]);
    } catch (error) {
        // Born by someone else between the read and here: their commit stands, and this one is left unreferenced.
        if ((await headSha(dir, git)) !== undefined) {
            return false;
        }
        throw error;
    }
    return true;
};
