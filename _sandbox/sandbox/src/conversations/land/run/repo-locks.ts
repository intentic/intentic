import type { AgentWorktrees } from "../../worktrees/worktrees.js";
import { withoutBuilds } from "../rederive.js";

/**
 * `task` with every one of these repos locked, so nothing else stages, discards, lands or commits between a check and the
 * write made on it. Alphabetical, so composed writes queue instead of deadlocking each other. A build compiling one of the
 * main trees in `builtIn` is waited out first, outside the locks, so a commit is not held behind it too.
 */
export const withReposLocked = <T>(
    worktrees: Pick<AgentWorktrees, "withRepoLock">,
    repos: readonly string[],
    builtIn: (repo: string) => string | undefined,
    task: () => Promise<T>,
): Promise<T> => {
    const ordered = [...new Set(repos)].sort();
    const acquire = async (index: number): Promise<T> => {
        const repo = ordered[index];
        return repo === undefined ? task() : worktrees.withRepoLock(repo, async () => acquire(index + 1));
    };
    return withoutBuilds(ordered.flatMap((repo) => builtIn(repo) ?? []), () => acquire(0));
};
