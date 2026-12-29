import { defaultGit } from "@intentic/base/git";
import type { RunnerMainLines } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Services } from "../composition.js";
import { mainBranchOf } from "../git/agent-refs.js";
import { headBranchFromFiles, refShaFromFiles } from "../store/git/head-files.js";
import { discoverRepos, ROOT_REPO } from "../workspace/layout/repo-discovery.js";

// Where this sandbox's lines are, as a runner is told: read off git's own files, and git asked where they do not say
// (store/git/head-files.ts), since every turn sent to a runner asks it of every repo.

/** The branch the user's checkout of a repo is on; `main` where it is on none. */
export const mainBranchIn = async (dir: string): Promise<string> => {
    // a checkout whose files cannot be read is git's to answer for, and one git cannot read is taken for a new one's.
    const branch = (await headBranchFromFiles(dir).catch(() => undefined))?.branch ?? (await mainBranchOf(dir, defaultGit).catch(() => undefined));
    return branch ?? "main";
};

/** The commit a branch of a repo is at, undefined when it cannot be read (a branch not made yet). */
export const branchTipIn = async (dir: string, branch: string): Promise<string | undefined> => {
    const ref = `refs/heads/${branch}`;
    // unread files are git's to answer for, as above.
    const read = await refShaFromFiles(dir, ref).catch(() => undefined);
    return (
        read ??
        (await defaultGit(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).then(
            (out) => out.stdout.trim() || undefined,
            () => undefined,
        ))
    );
};

/** Every repository of this sandbox that has a commit, and where its main line is. */
export const mainLinesOf = async (services: Pick<Services, "agentWorktrees" | "workspace">): Promise<RunnerMainLines> => {
    const repos = [ROOT_REPO, ...(await discoverRepos(services.workspace.root))];
    const lines = await Promise.all(
        repos.map(async (repo) => {
            const dir = services.agentWorktrees.mainDir(repo);
            const mainBranch = await mainBranchIn(dir);
            const mainTip = await branchTipIn(dir, mainBranch);
            return mainTip === undefined ? [] : [{ repo, dir: repo === ROOT_REPO ? "" : repo, mainBranch, mainTip }];
        }),
    );
    return { repos: lines.flat() };
};
