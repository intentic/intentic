import { join } from "node:path";
import { serialLock } from "@intentic/base/async";
import { pathExists } from "@intentic/base/fs";
import { branchSha } from "../../../git/agent-refs.js";
import { headSha } from "../../../git/changes/changes.js";
import { captureWorktreeRemainder } from "../../../git/remote/root-repo.js";
import { withConversationTrailer } from "../../../git-identity.js";
import { sharedTitleOf } from "../../seal/seal-family.js";
import { lineDirOf } from "../branch/branch-land.js";
import { type LandRun, overRepos, writtenInto } from "./land-run.js";
import { type InstallRunner, lockfileInstall, reconcileLockfile } from "../lockfile-reconcile.js";

export interface LockfileFailure {
    readonly repo: string;
    readonly reason: string;
}

export interface FoundTip {
    readonly tip: string;
    readonly refDir: string;
    // The tip alone is the conversation's work here: the checkout holds nothing past it but what no commit takes.
    readonly whole: boolean;
}

// The branch tip to land, and where ref-only reads run: the worktree while attached, the main repo after. A retired
// checkout still holds the branch's work via the shared store: not 'nothing to land'. Undefined: no branch at all.
const tipOf = async ({ worktrees, entry, git }: LandRun, repo: string, main: string): Promise<FoundTip | undefined> => {
    const attached = await worktrees.attached(entry.id, repo);
    const worktree = worktrees.worktreeDir(entry.id, repo);
    if (!attached) {
        const tip = await branchSha(main, entry.placement.branch, git);
        return tip === undefined ? undefined : { tip, refDir: main, whole: true };
    }
    // Stages staged/unstaged/untracked alike; a no-op when the only change is a nested repo's gitlink.
    const captured = await captureWorktreeRemainder(
        repo,
        worktree,
        withConversationTrailer(`Agent: ${sharedTitleOf(entry) ?? entry.id}`, entry.id),
        worktrees.mainDir("root"),
        git,
    );
    const tip = await headSha(worktree, git);
    if (tip === undefined) {
        throw new Error(`${worktree} stands on no commit to land`);
    }
    return { tip, refDir: worktree, whole: captured !== "kept" };
};

// Repos made ready at once: nearly every repo of a composition was written nothing in, and costs one status.
const PREPARED_AT_ONCE = 8;

interface PreparedRepos {
    // Each repo's work as a commit on its branch; none for a repo whose main checkout is gone, which planRepo reports, nor
    // for one with no branch.
    readonly tips: ReadonlyMap<string, FoundTip>;
    readonly lockfileFailures: readonly LockfileFailure[];
}

// What a land makes of the conversation's own checkouts, ahead of every lock: each repo's remainder committed, and its
// lockfile brought up to a manifest that delta changed, in a commit after it, so one patch carries both. Neither touches a
// main tree, and a resolution can run for minutes, so held under the repos' locks they queued the board behind a dozen
// statuses, most of them of repos with nothing to land (2026-12-22: half of a pressed land).
export const prepareRepos = async (run: LandRun): Promise<PreparedRepos> => {
    const tips = new Map<string, FoundTip>();
    const failed = new Map<string, LockfileFailure>();
    // One resolution at a time, as a package manager's cost asks for: a delta seldom moves two repos' manifests.
    const oneAtATime = serialLock();
    const resolution = lockfileInstall(run.entry.id);
    const install: InstallRunner = (dir) => oneAtATime(() => resolution(dir));
    await overRepos(run, PREPARED_AT_ONCE, async (composed) => {
        const { repo } = composed;
        if (!(await pathExists(join(writtenInto(run, repo), ".git")))) {
            return;
        }
        const capture = (): Promise<FoundTip | undefined> => run.time("prepare", "tip", () => tipOf(run, repo, lineDirOf(run.worktrees, run.lines, repo)), repo);
        const found = await capture();
        if (found === undefined) {
            return;
        }
        tips.set(repo, found);
        const checkout = run.worktrees.worktreeDir(run.entry.id, repo);
        if (found.refDir !== checkout) {
            return;
        }
        const from = composed.landedTip ?? composed.base;
        const reconciled = await run.time("prepare", "lockfiles", () => reconcileLockfile(checkout, from, found.tip, run.git, install), repo);
        if (reconciled.outcome === "failed") {
            failed.set(repo, { repo, reason: reconciled.reason });
        }
        if (reconciled.outcome === "regenerated") {
            tips.set(repo, (await capture()) ?? found);
        }
    });
    return { tips, lockfileFailures: run.entry.placement.repos.flatMap(({ repo }) => failed.get(repo) ?? []) };
};
