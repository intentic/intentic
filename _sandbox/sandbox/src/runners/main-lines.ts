import { defaultGit } from "@intentic/base/git";
import { type RunnerMainLines, type RunnerSync, submoduleWithin } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Services } from "../composition.js";
import { opt } from "../opt.js";
import { mainBranchOf } from "../git/agent-refs.js";
import { type MainSide, mainSideOf } from "../git/gitlinks/submodule-place.js";
import { noteTold } from "../git/gitlinks/placed-submodule.js";
import { statesToTell } from "../git/gitlinks/submodule-state.js";
import { keptSubmodules, leaveState } from "../git/gitlinks/submodule-store.js";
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

type Submodules = NonNullable<RunnerSync["repos"][number]["submodules"]>;

/** The submodules this sandbox keeps of a repo, those inside them too, as a runner asks for each (runnerSubmodule). */
export const submodulesKept = async (repo: string, dir: string): Promise<Submodules> => {
    const found: { name: string }[] = [];
    const within = async (main: MainSide, outer: string): Promise<void> => {
        for (const { name, side } of await keptSubmodules(main, defaultGit)) {
            const at = submoduleWithin(outer, name);
            found.push({ name: at });
            await within(side, at);
        }
    };
    // Root's are repositories of the workspace, each synced as itself. A repo git cannot read keeps none.
    const main = repo === ROOT_REPO ? undefined : await mainSideOf(dir);
    await (main === undefined ? undefined : within(main, "").catch(() => undefined));
    return found;
};

/**
 * The same with the open work a conversation's checkout here has in each, put where a runner can fetch it: a turn sent there
 * goes on from it. Asked with no turn at work in the checkout.
 */
export const submodulesLeft = async (kept: Submodules, dir: string, checkout: string, id: string): Promise<Submodules> => {
    const main = kept.length === 0 ? undefined : await mainSideOf(dir);
    if (main === undefined) {
        return kept;
    }
    const left = new Map<string, string>();
    for (const { name, main: side, checkout: at, state } of await statesToTell({ checkout, main }, defaultGit)) {
        await leaveState({ checkout: at, main: side }, id, state, defaultGit);
        await noteTold(at, state);
        left.set(name, state);
    }
    return kept.map(({ name }) => ({ name, ...opt("left", left.get(name)) }));
};

/** Every repository of this sandbox that has a commit, and where its main line is. */
export const mainLinesOf = async (services: Pick<Services, "agentWorktrees" | "workspace">): Promise<RunnerMainLines> => {
    const repos = [ROOT_REPO, ...(await discoverRepos(services.workspace.root))];
    const lines = await Promise.all(
        repos.map(async (repo) => {
            const dir = services.agentWorktrees.mainDir(repo);
            const mainBranch = await mainBranchIn(dir);
            const mainTip = await branchTipIn(dir, mainBranch);
            return mainTip === undefined ? [] : [{ repo, dir: repo === ROOT_REPO ? "" : repo, mainBranch, mainTip, submodules: await submodulesKept(repo, dir) }];
        }),
    );
    return { repos: lines.flat() };
};
