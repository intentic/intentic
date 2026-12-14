import type { BackupProblemKind } from "@intentic/sandbox-contract/schemas/git/backup";
import { retriesByItself } from "@intentic/sandbox-contract/schemas/git/backup-problem";

// WHEN A REPOSITORY IS SENT, decided here without touching anything, so every rule below is a unit test: the backup
// engine (backup-status.ts) reads the position and the problem standing, asks, and acts on the answer.
//
// - Hands-off: a branch ahead of the one it tracks goes once the repository has been quiet QUIET_MS (a burst of
//   commits is one push), at boot after WARMUP_MS, and at once after following the remote merged something in. A
//   branch with a remote but no upstream is published. With a detached HEAD or no commit yet there is nothing to send.
// - Hands-on: only the back-up rule's moment, right after a land's commit (`landed`), and a press. Never a publish by
//   itself: a branch that tracks nothing is left for its owner.
// - A press (`press`: Back up now, "it is not a secret", the Push button) skips the quiet wait and the backoff.
// - After a problem: `remote-ahead`, `unreachable` and `other` are tried again on a backoff (2 min doubling to 1 h) and
//   when following the remote brings something in. Every other kind (`secret`, `auth`, `protected`, `too-large`,
//   `hook`, `remote-clash`) holds until something changes: a new commit on the branch, a settings change, a press.

export const QUIET_MS = 20_000;
// Behind boot's own restores and resumes, as following the remote waits (follow-origin.ts).
export const WARMUP_MS = 60_000;
export const BACKOFF_FLOOR_MS = 2 * 60_000;
export const BACKOFF_CAP_MS = 60 * 60_000;

// What asked for a decision.
// - quiet: the repository's refs stopped moving QUIET_MS ago
// - boot: the daemon started and warmed up
// - follow: following the remote merged something in, or could reach the remote again
// - retry: a retryable problem's backoff ran out
// - settings: the settings that decide backing up changed
// - landed: the back-up rule's moment, right after a land's commit
// - press: a person or an agent asked for it
export type SendTrigger = "quiet" | "boot" | "follow" | "retry" | "settings" | "landed" | "press";

/** Where a repository's branch stands, as backup-status.ts reads it. */
export interface BackupPosition {
    // The checked-out branch; absent on a detached HEAD or an unborn branch.
    readonly branch?: string | undefined;
    readonly detached: boolean;
    // The branch has no commit yet.
    readonly unborn: boolean;
    // The remote it tracks, else the one a first push would go to; absent with no remote at all.
    readonly remote?: string | undefined;
    // The remote branch it tracks; absent when it was never published.
    readonly upstream?: string | undefined;
    readonly ahead: number;
    readonly behind: number;
    // HEAD's full sha; absent when unborn.
    readonly head?: string | undefined;
}

/** The problem standing on a repository, as far as deciding is concerned. */
export interface StandingProblem {
    readonly kind: BackupProblemKind;
    // HEAD when it was met: a new commit is "something changed".
    readonly head?: string | undefined;
    // The settings when it was met (settingsKey): a change is "something changed" too.
    readonly settings: string;
}

export interface SendSituation {
    readonly handsOff: boolean;
    readonly trigger: SendTrigger;
    readonly position: BackupPosition;
    readonly standing?: StandingProblem | undefined;
    // The settings as they stand now (settingsKey).
    readonly settings: string;
    readonly now: number;
    // When a retryable problem may be tried again by itself; absent with none waiting.
    readonly retryAt?: number | undefined;
}

export type SkipReason =
    // No remote at all: nowhere to send to.
    | "no-remote"
    | "unborn"
    | "detached"
    // Everything saved here is on the remote already.
    | "nothing-to-send"
    // Hands-on, and not the rule's moment nor a press.
    | "manual"
    // Hands-on: a branch that tracks nothing is its owner's to publish.
    | "not-published"
    // A problem that waits for something to change, and nothing has.
    | "held"
    // A retryable problem's wait has not run out.
    | "backoff";

export type SendDecision = { readonly send: true; readonly publish: boolean } | { readonly send: false; readonly why: SkipReason };

const skip = (why: SkipReason): SendDecision => ({ send: false, why });

// Triggers that are themselves news a retryable problem may be over: the wait ran out, the remote answered again, or
// the settings moved.
const RETRY_NOW: ReadonlySet<SendTrigger> = new Set(["retry", "follow", "settings"]);

// What the branch's own position rules out, whoever asks: nowhere to send to, nothing to send, no branch to send.
const positionSkip = (position: BackupPosition): SkipReason | undefined => {
    if (position.remote === undefined) {
        return "no-remote";
    }
    if (position.unborn) {
        return "unborn";
    }
    if (position.detached || position.branch === undefined) {
        return "detached";
    }
    return position.upstream !== undefined && position.ahead === 0 ? "nothing-to-send" : undefined;
};

// What the problem standing rules out for a send nobody pressed: one that waits for a change nothing made, or a
// retryable one whose wait has not run out.
const standingSkip = (situation: SendSituation, standing: StandingProblem): SkipReason | undefined => {
    if (!retriesByItself(standing.kind)) {
        const changed = standing.head !== situation.position.head || standing.settings !== situation.settings;
        return changed ? undefined : "held";
    }
    const waiting = situation.retryAt !== undefined && situation.now < situation.retryAt;
    return waiting && !RETRY_NOW.has(situation.trigger) ? "backoff" : undefined;
};

/** Whether to send now, and whether that send publishes the branch. */
export const decideSend = (situation: SendSituation): SendDecision => {
    const { position, trigger, handsOff, standing } = situation;
    const ruledOut = positionSkip(position);
    if (ruledOut !== undefined) {
        return skip(ruledOut);
    }
    const publish = position.upstream === undefined;
    if (trigger === "press") {
        return { send: true, publish };
    }
    if (trigger === "landed") {
        return publish && !handsOff ? skip("not-published") : { send: true, publish };
    }
    if (!handsOff) {
        return skip("manual");
    }
    const held = standing === undefined ? undefined : standingSkip(situation, standing);
    return held === undefined ? { send: true, publish } : skip(held);
};

/** The wait before the `failures`th retry in a row (1-based): 2 min, 4, 8 … up to an hour. */
export const retryDelay = (failures: number, floorMs = BACKOFF_FLOOR_MS, capMs = BACKOFF_CAP_MS): number =>
    Math.min(capMs, floorMs * 2 ** Math.max(0, Math.min(failures - 1, 30)));

/**
 * The settings that decide backing up, as one comparable string: a change is "something changed" for a held problem.
 * Only these, so a theme or a timezone saved elsewhere lets nothing go.
 */
export const settingsKey = (settings: { readonly mode: string; readonly backupDestination: string; readonly followOrigin: boolean }, automatic: boolean): string =>
    JSON.stringify([settings.mode, settings.backupDestination, settings.followOrigin, automatic]);
