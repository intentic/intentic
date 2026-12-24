import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultGit, gitInit, type GitRunner } from "@intentic/base/git";
import type { Logger } from "pino";
import { AGENT_GIT_AUTHOR } from "../../git-identity.js";
import { textFile } from "../../store/plain-files/text-file.js";
import { freeGitDirFor, reviveLostGitDirs } from "../../workspace/layout/git-dir-owners.js";
import { repoGitDir, syncProjectExclude } from "../../workspace/layout/git-layout.js";
import { discoverRepos } from "../../workspace/layout/repo-discovery.js";
import type { WorkspacePaths } from "../../workspace/workspace.js";
import { commitWorktreeRemainder } from "./root-repo.js";

/* A FOLDER WHOSE `.git` LEADS NOWHERE. Its pointer names a git dir on /history that is gone, so every git command in it
   ends in "fatal: not a git repository: /history/gits/<name>": its history could not be read, its changes showed only
   that error, and no conversation could work in it. Cloud machines had one each: until 1.468.0 the reaper did not know
   the resolved path git writes there and put the starter site's git dir in the trash (git-dir-owners.ts gitsSpellings).

   In the trash, the dir comes back whole. Past the trash's fourteen days it does not, and the folder is made a
   repository again: the files are all there, only their history is lost, and git will not `init` over the dangling
   pointer by itself. The first commit is made here for the reason project-repo.ts gives: with no HEAD, a conversation's
   checkout leaves the folder out. */

export const remadeSubject = (repo: string): string => `${repo} as it stood when its earlier history was lost`;

const remake = async (
    repo: string,
    repos: readonly string[],
    workspace: WorkspacePaths,
    historyRoot: string,
    logger: Logger,
    git: GitRunner,
): Promise<void> => {
    const user = await freeGitDirFor({ workspaceRoot: workspace.root, historyRoot, logger }, repos, repo);
    if (user !== undefined) {
        logger.warn({ repo, user }, "git dirs: a folder lost its git dir and another checkout holds its name, left as it is");
        return;
    }
    const dir = join(workspace.root, repo);
    const pointer = join(dir, ".git");
    const led = await textFile(pointer).read();
    await rm(pointer, { force: true });
    try {
        await gitInit(dir, repoGitDir(historyRoot, repo), git);
    } catch (error) {
        // Still a repository to everything that asks: without a `.git` its files would read as the workspace's own.
        await writeFile(pointer, led);
        throw error;
    }
    // Before the first commit, which would otherwise take a dependency folder the project's own .gitignore does not name.
    await syncProjectExclude(dir);
    if (!(await commitWorktreeRemainder(repo, dir, remadeSubject(repo), workspace.root, git))) {
        await git(dir, [
            "-c",
            `user.name=${AGENT_GIT_AUTHOR.name}`,
            "-c",
            `user.email=${AGENT_GIT_AUTHOR.email}`,
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            remadeSubject(repo),
        ]);
    }
    logger.warn({ repo }, "git dirs: a folder's git dir was gone for good, it is a repository again from the files it holds");
};

/** Every repository whose git dir is gone from /history made readable again: from the trash, else from its files. */
export const restoreLostGitDirs = async (
    workspace: WorkspacePaths,
    historyRoot: string,
    logger: Logger,
    git: GitRunner = defaultGit,
): Promise<void> => {
    const repos = await discoverRepos(workspace.root);
    // One at a time: each asks which other checkout uses the name it is about to take.
    for (const repo of await reviveLostGitDirs({ workspaceRoot: workspace.root, historyRoot, logger }, repos)) {
        await remake(repo, repos, workspace, historyRoot, logger, git).catch((err) =>
            logger.warn({ err, repo }, "git dirs: could not make a folder a repository again, git stays unable to read it"),
        );
    }
};
