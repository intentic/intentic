import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { GitPublishFileResult } from "@intentic/sandbox-contract/schemas/git/git-history";
import { AGENT_GIT_AUTHOR } from "../../git-identity.js";
import { commitOnly } from "../changes/changes-index.js";
import { gitFailureReason } from "../git.js";
import { operationInProgress } from "./operation.js";
import { pushBranch, remoteState } from "../remote/remote.js";

// Writes one file, commits that path alone, pushes it, and reports how far it got — automating the publisher-claim flow
// a creator would otherwise do by hand. A proof only counts on the DEFAULT branch (the verifier reads `HEAD/<file>`),
// so the branch is checked before anything is written.

// The default branch a clone recorded for the remote (`<remote>/HEAD`): local and free, so a hot path may ask it;
// undefined for a repo pushed rather than cloned.
export const trackedDefaultBranchOf = async (dir: string, remote: string, git: GitRunner = defaultGit): Promise<string | undefined> => {
    const prefix = `${remote}/`;
    const local = await git(dir, ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`]).catch(() => undefined);
    const short = local?.stdout.trim() ?? "";
    return short.startsWith(prefix) && short.length > prefix.length ? short.slice(prefix.length) : undefined;
};

// The remote's default branch. `origin/HEAD` (local, free) covers a clone; a pushed-not-cloned repo falls back to
// `ls-remote --symref`. Undefined means genuinely unknown, not "does not match".
export const defaultBranchOf = async (dir: string, remote: string, git: GitRunner = defaultGit): Promise<string | undefined> => {
    const tracked = await trackedDefaultBranchOf(dir, remote, git);
    if (tracked !== undefined) {
        return tracked;
    }
    const remoteRead = await git(dir, ["ls-remote", "--symref", remote, "HEAD"]).catch(() => undefined);
    // `ref: refs/heads/main\tHEAD` on the first line, when the remote advertises a symref at all.
    return /^ref:\s+refs\/heads\/(\S+)\s+HEAD$/m.exec(remoteRead?.stdout ?? "")?.[1];
};

interface PublishFileInput {
    readonly path: string;
    readonly content: string;
    readonly message: string;
}

// `write` is injected so path resolution (guardRepoPath) stays the router's job; refusals, ordering and the partial-run
// report are the same for every caller.
export const publishFile = async (
    dir: string,
    file: PublishFileInput,
    write: (content: string) => Promise<void>,
    git: GitRunner = defaultGit,
): Promise<GitPublishFileResult> => {
    // Every refusal below happens BEFORE the write, which is what lets them all share this: nothing moved.
    const idle = { ok: false as const, wrote: false, committed: false, pushed: false };

    // Checked first: git rejects a partial commit while MERGE_HEAD exists, but only after staging, so trying would cost
    // a moved index for nothing.
    const operation = await operationInProgress(dir);
    if (operation !== undefined) {
        return { ...idle, reason: `this repo is part-way through a ${operation}, finish or abort that first` };
    }

    const state = await remoteState(dir, {}, git);
    if (state.branch === undefined) {
        return { ...idle, reason: `this repo has no branch checked out` };
    }
    if (state.remote === undefined) {
        return { ...idle, branch: state.branch, reason: `this repo has no remote, so nothing in it can be published` };
    }
    const defaultBranch = await defaultBranchOf(dir, state.remote, git);
    // An unknown default branch isn't a refusal (unwritten `origin/HEAD`, unreachable remote); the publish proceeds
    // without `defaultBranch`, and verify downstream is what confirms it.
    if (defaultBranch !== undefined && defaultBranch !== state.branch) {
        return {
            ...idle,
            branch: state.branch,
            defaultBranch,
            reason: `you're on ${state.branch} and this has to land on ${defaultBranch}, switch branch and try again`,
        };
    }

    const at = { wrote: true, branch: state.branch, ...(defaultBranch !== undefined ? { defaultBranch } : {}) };
    await write(file.content);

    // This path alone, leaving other staged work untouched. Nothing committed means the file already was (a second click,
    // or a retry after a failed push), and goes on to the push.
    let committed: boolean;
    try {
        committed = await commitOnly(dir, [file.path], file.message, AGENT_GIT_AUTHOR, git);
    } catch (error) {
        return { ...idle, ...at, reason: gitFailureReason(error, `git refused to commit the file`) };
    }

    const pushed = await pushBranch(dir, { branch: state.branch }, git);
    if (!pushed.ok) {
        // The commit is real and local; reporting that spares a retry from turning into a hunt for a lost file.
        return { ok: false, ...at, committed, pushed: false, reason: pushed.reason };
    }
    return { ok: true, ...at, committed, pushed: true };
};
