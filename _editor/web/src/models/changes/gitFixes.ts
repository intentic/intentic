import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { needsPullRequest } from "@intentic/sandbox-contract/schemas/git/backup-problem";
import { PULL_REQUEST_FACT, pushGoal, syncGoal } from "@intentic/sandbox-contract/briefs/backup-fixes";
import type { AgentFix } from "../fixes/agentFix";

// What a Fix with agent press asks about each git failure the Changes panel and the push card show (agentFix.ts). Every
// one of them is about the owner's own checkout (its commits, its index, its remote), so every one works in it: a copy
// would repair a branch nobody is looking at. The words are the agent's, so they are English, like every brief the app
// composes for one. The goals are the contract's (briefs/backup-fixes.ts), shared with the agent the daemon hands a backup
// problem to by itself, so a press and the hand-over ask for the same fix.

/** A pull, or the pull half of a sync, that git refused: a conflict between my commits and the upstream's, or a tree in the way. */
export const syncFix = (failure: { readonly repo: string; readonly title: string; readonly reason: string; readonly push: boolean }): AgentFix => ({
    title: failure.title,
    repo: failure.repo,
    reason: failure.reason,
    goal: syncGoal(failure.push),
    tree: `shared`,
});

// Whether a refused push was refused by a rule that sends changes through a pull request: read where the daemon's backup
// status reads it (schemas/git/backup-problem.ts), so the brief and the status never disagree about a protected branch.
export { needsPullRequest };

/**
 * A push that settled refused: its hook, the remote, or a rule on the branch said no. One stopped bringing in the remote's
 * newer commits asks for what a sync git refused asks for, since that is what is left to do.
 */
export const pushFix = (title: string, run: PushRun): AgentFix => {
    if (run.stoppedBy !== undefined) {
        return syncFix({ repo: run.repo, title, reason: run.reason ?? run.command, push: true });
    }
    const viaPullRequest = needsPullRequest(run);
    return {
        title,
        repo: run.repo,
        command: run.command,
        reason: run.reason,
        output: run.output,
        facts: viaPullRequest ? [PULL_REQUEST_FACT] : [],
        goal: pushGoal(viaPullRequest),
        tree: `shared`,
    };
};

/** A commit a hook (or git itself) refused, with the message still in the box. */
export const commitFix = (failure: { readonly repo: string; readonly title: string; readonly reason: string; readonly message: string }): AgentFix => ({
    title: failure.title,
    repo: failure.repo,
    reason: failure.reason,
    facts: failure.message.trim() === `` ? [] : [`The commit message I wrote: "${failure.message.trim()}"`],
    goal:
        `Find out what refused the commit and fix it. If a hook (pre-commit, commit-msg, a linter, a test) refused it, run it yourself, fix what it found in the staged changes, stage the fixes, and commit with my message, ` +
        `changing the message only if the hook refused the message itself. Never skip the hooks (no --no-verify).`,
    tree: `shared`,
});

/** A merge, rebase, cherry-pick or revert left in progress with conflicts, as git leaves one for a person to finish. */
export const operationFix = (failure: { readonly repo: string; readonly title: string; readonly operation: string; readonly conflicted: readonly string[] }): AgentFix => ({
    title: failure.title,
    repo: failure.repo,
    facts: [
        `A ${failure.operation} is in progress.`,
        ...(failure.conflicted.length === 0 ? [] : [`Conflicted files: ${failure.conflicted.map((path) => `\`${path}\``).join(`, `)}`]),
    ],
    goal:
        `Finish the ${failure.operation}: resolve each conflicted file by reading both sides and keeping what each side meant, run this repository's own checks over those files, ` +
        `stage them, and continue until the ${failure.operation} is done. Abort it only if I agree.`,
    tree: `shared`,
});

/** A repository git could not read at all. */
export const unreadableFix = (failure: { readonly repo: string; readonly title: string; readonly reason: string }): AgentFix => ({
    title: failure.title,
    repo: failure.repo,
    reason: failure.reason,
    goal: `Find out why git cannot read this repository (a lock left behind, a corrupt index, a broken ref, a missing object) and repair it without losing any commit or uncommitted change.`,
    tree: `shared`,
});
