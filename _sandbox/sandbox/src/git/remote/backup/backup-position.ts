import type { BackupDestination, BackupState } from "@intentic/sandbox-contract/schemas/git/backup";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { headSha } from "../../changes/changes.js";
import { upstreamOf } from "../../ops/branches.js";
import { laneOf, reviewTip } from "./backup-review.js";
import type { BackupPosition } from "./backup-schedule.js";
import { remoteState } from "../remote.js";

// Where a repository's branch stands against its remote, read the way the Changes scan reads it (remote.ts
// remoteState, kept per change the checkout feed counts) plus HEAD off its files: no second scan, and a read per status
// costs nothing a commit or a push has not already paid for.

export const readPosition = async (dir: string, git: GitRunner = defaultGit): Promise<BackupPosition> => {
    const state = await remoteState(dir, {}, git);
    const head = await headSha(dir, git);
    const unborn = head === undefined;
    return {
        branch: state.branch,
        detached: !unborn && state.branch === undefined,
        unborn,
        remote: state.remote,
        upstream: state.upstream,
        ahead: state.ahead,
        behind: state.behind,
        head,
    };
};

// A commit's full sha, or undefined when the ref names none.
const shaOf = async (dir: string, ref: string, git: GitRunner): Promise<string | undefined> => {
    try {
        return (await git(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).stdout.trim() || undefined;
    } catch {
        // allow(silent-catch): `--verify --quiet` fails, silently, exactly when the ref names no commit.
        return undefined;
    }
};

/** What one push of `branch` would send: its tip, what its upstream already holds, and whether it publishes. */
export interface SendEnds {
    readonly to: string;
    readonly from?: string | undefined;
    readonly publish: boolean;
}

// Whether `ancestor` is `descendant` or one of its ancestors.
const builtOn = async (dir: string, ancestor: string, descendant: string, git: GitRunner): Promise<boolean> => {
    try {
        await git(dir, ["merge-base", "--is-ancestor", ancestor, descendant]);
        return true;
    } catch {
        // allow(silent-catch): exit 1 is git's "no"; any other failure is no answer either, and the upstream stands in.
        return false;
    }
};

// Read for the branch the push names, which a Push press may choose; undefined when it has no commit. With the
// pull-request destination, what the remote already has is the review branch, when the branch builds on it.
export const sendEnds = async (dir: string, branch: string, destination: BackupDestination = "branch", git: GitRunner = defaultGit): Promise<SendEnds | undefined> => {
    const to = await shaOf(dir, `refs/heads/${branch}`, git);
    if (to === undefined) {
        return undefined;
    }
    // Never guessed: a failed read must not make a tracked branch look unpublished (remote.ts pushPlan refuses the same).
    const { upstream, remote } = await upstreamOf(dir, branch, git);
    if (upstream === undefined) {
        return { to, publish: true };
    }
    const lane = destination === "pull-request" ? laneOf({ branch, remote, upstream }) : undefined;
    const review = lane === undefined ? undefined : await reviewTip(dir, lane, git);
    if (review !== undefined && (await builtOn(dir, review, to, git))) {
        return { to, from: review, publish: false };
    }
    return { to, from: await shaOf(dir, upstream, git), publish: false };
};

// The URL a remote fetches from, for the host an `auth` problem names.
export const remoteUrlOf = async (dir: string, remote: string, git: GitRunner = defaultGit): Promise<string | undefined> => {
    try {
        return (await git(dir, ["remote", "get-url", remote])).stdout.trim() || undefined;
    } catch {
        // allow(silent-catch): a remote git cannot name has no host to name; the problem goes without one.
        return undefined;
    }
};

/** What the engine knows besides the position, for the one state a repository is in. */
export interface StateFacts {
    readonly position: BackupPosition;
    readonly handsOff: boolean;
    // A push of it is going now.
    readonly sending: boolean;
    readonly problem: boolean;
    // A send is on its way: the quiet wait armed, or a press being saved and sent.
    readonly pending: boolean;
    // A press (Back up now) is being saved and sent: it reads as waiting over a standing problem, which its push may
    // clear, so whoever pressed (`backup now --wait`) waits for that push rather than reading the old problem.
    readonly pressed?: boolean;
}

/**
 * The state a person reads (schemas/git/backup.ts BackupState), first match wins: nowhere to send to, a push going, a
 * press on its way, a problem standing, then how what is saved here compares with the remote. A branch with no commit has nothing to lose
 * and reads as backed up; a detached HEAD has no branch to publish (hands-off says so as a problem instead).
 */
export const stateOf = (facts: StateFacts): BackupState => {
    const { position } = facts;
    if (position.remote === undefined) {
        return "no-remote";
    }
    if (facts.sending) {
        return "sending";
    }
    if (facts.pressed === true) {
        return "waiting";
    }
    if (facts.problem) {
        return "problem";
    }
    if (position.unborn) {
        return "backed-up";
    }
    if (position.detached || position.upstream === undefined) {
        return facts.handsOff && !position.detached ? "waiting" : "not-published";
    }
    if (position.ahead === 0) {
        return "backed-up";
    }
    return facts.handsOff || facts.pending ? "waiting" : "manual";
};
