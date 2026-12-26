import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import { hostOfFailure, type PushFailureText, pushProblemKind } from "@intentic/sandbox-contract/schemas/git/backup-problem";
import { opt } from "../../../opt.js";
import { arrangeRetry, cancelRetry, decide, settingsMoved } from "./backup-decide.js";
import { type Engine, positionOf, recordOf, situationOf, touch } from "./backup-engine.js";
import type { MetProblem, ProblemSource } from "./backup-problems.js";
import { remoteUrlOf } from "./backup-position.js";
import { reviewPullRequest } from "./backup-pull-request.js";
import type { RepoFollow } from "../follow-origin.js";
import { clashReason } from "../follow-upstream.js";

// What the backup engine hears from elsewhere: every settled push of the main tree, however it was started
// (push-run.ts onSettled), and every round of following the remote (follow-origin.ts onRound).

// Enough of the end of a refused push for the reason and the hook's last words; the terminal keeps all of it.
const OUTPUT_TAIL = 4000;

// The host whose account an `auth` problem asks for: the remote's own URL, else whatever the failure names.
const hostOf = async (engine: Engine, repo: string, text: PushFailureText): Promise<string | undefined> => {
    const dir = engine.deps.mainDir(repo);
    const { remote } = await positionOf(dir);
    return hostOfFailure(text, remote === undefined ? undefined : await remoteUrlOf(dir, remote));
};

// A problem met as the repository and the settings stand now; answers whether it is new.
const meet = async (engine: Engine, repo: string, met: MetProblem, source: ProblemSource): Promise<boolean> => {
    const { key } = await situationOf(engine);
    const { head } = await positionOf(engine.deps.mainDir(repo), true);
    return engine.problems.meet(repo, met, source, head, key);
};

// One line on the activity feed, whose failure is the log's.
const note = (engine: Engine, repo: string, event: Parameters<Engine["deps"]["activity"]["append"]>[0]): Promise<unknown> =>
    engine.deps.activity.append(event).catch((error: Error) => engine.deps.logger.warn({ err: error, repo }, "backup: activity append failed"));

// A push that went clears every problem and starts the backoff over; with the pull-request destination, its pull
// request is opened or found.
const passed = (engine: Engine, repo: string): void => {
    const rec = recordOf(engine, repo);
    cancelRetry(rec);
    rec.failures = 0;
    rec.lastBackedUpAt = Date.now();
    engine.problems.clear(repo);
    void reviewPullRequest(engine, repo);
    // Commits made while it went wait for one more look: the quiet wait skipped them while a push was going.
    decide(engine, repo, "quiet");
};

/**
 * A settled push of the main tree, pressed or started here. A refusal becomes the repository's problem, of the kind
 * its words read as, except a remote that moved on while following it already named a clash, which stays the clash.
 */
export const settled = async (engine: Engine, run: PushRun): Promise<void> => {
    if (run.status === "passed") {
        passed(engine, run.repo);
        return;
    }
    // Cancelled is the owner's own hand; an `error` with nothing run is a situation the status already shows (no
    // branch, no remote, no commit).
    if (run.status !== "failed" && !(run.status === "error" && run.output !== "")) {
        touch(engine, run.repo);
        return;
    }
    const kind = run.timedOut === true ? "other" : pushProblemKind(run);
    // The push met the clash itself, bringing the remote's commits in to go again (push-run.ts).
    if (run.stoppedBy?.kind === "clash") {
        await clashed(engine, run.repo, run.stoppedBy.paths);
        arrangeRetry(engine, run.repo, kind);
        return;
    }
    if (kind === "remote-ahead" && engine.problems.standing(run.repo)?.problem.kind === "remote-clash") {
        arrangeRetry(engine, run.repo, kind);
        return;
    }
    const host = kind === "auth" ? await hostOf(engine, run.repo, run) : undefined;
    const reason = run.timedOut === true ? "the push hit its time limit and was stopped" : (run.reason ?? "the push did not go");
    await meet(engine, run.repo, { kind, reason, command: run.command, output: run.output.slice(-OUTPUT_TAIL), ...opt("host", host) }, "push");
    arrangeRetry(engine, run.repo, kind);
    if (kind === "protected") {
        await switchToReview(engine, run.repo);
    }
};

// What the feed calls a repository: the workspace's own by what it is, any other by its folder.
const repoLabel = (repo: string): string => (repo === "root" ? "This project" : repo);

// The feed's one line for the switch. Only a hands-off sandbox switches, and its people read plain words rather than
// git's (sandbox-mode.ts audienceOfMode), so it says review, not pull request; the log line keeps git's words.
const reviewSwitchLine = (repo: string): string => `${repoLabel(repo)} only takes changes after someone reviews them, so backups are now sent for review`;

/**
 * A branch that takes changes only through review, met while hands-off: backups go as a pull request from now on. The
 * settings say so (a write through the store, so the Agent tab shows it and a person can switch it back), the feed says
 * so in one line, and the send the refusal held goes at once, onto the review branch. Once per run of the daemon, so a
 * person who switched it back is not overruled by the next refusal. Hands-on never switches by itself: its problem
 * offers the switch instead.
 */
const switchToReview = async (engine: Engine, repo: string): Promise<void> => {
    const { settings, handsOff } = await situationOf(engine);
    if (!handsOff || settings.backupDestination !== "branch" || engine.switchedToReview || engine.wiring.setDestination === undefined) {
        return;
    }
    engine.switchedToReview = true;
    await engine.wiring.setDestination("pull-request");
    engine.deps.logger.info({ repo }, "backup: the branch takes changes only through review, so backups now go as a pull request");
    await note(engine, repo, { direction: "system", type: "git.backup_destination", content: reviewSwitchLine(repo) });
    // The destination is part of what a held problem compares: every repository's held send decides again, and goes.
    await settingsMoved(engine);
};

// Following stopped short of a merge: the clash is the problem, and a new one is one line on the activity feed.
const clashed = async (engine: Engine, repo: string, conflicted: readonly string[]): Promise<void> => {
    const paths = [...conflicted].toSorted();
    const reason = clashReason(paths);
    if (await meet(engine, repo, { kind: "remote-clash", reason, paths }, "follow")) {
        await note(engine, repo, { direction: "system", type: "git.remote_clash", content: `${repo}: ${reason}`, outcome: "error" });
    }
};

// A fetch the remote refused for its credential: `auth`, when no push is around to say what it met.
const fetchRefused = async (engine: Engine, repo: string, reason: string): Promise<void> => {
    if (pushProblemKind({ reason }) !== "auth") {
        return;
    }
    const held = engine.problems.standing(repo);
    if ((held !== undefined && held.source !== "fetch") || engine.deps.pushRuns.state(repo).status === "running") {
        return;
    }
    const host = await hostOf(engine, repo, { reason });
    await meet(engine, repo, { kind: "auth", reason, ...opt("host", host) }, "fetch");
};

// One round's outcome, read in its turn (followed).
const readRound = async (engine: Engine, { repo, outcome }: RepoFollow): Promise<void> => {
    const rec = recordOf(engine, repo);
    const before = rec.lastFollow;
    if (outcome.status !== "deferred") {
        rec.lastFollow = outcome.status;
    }
    switch (outcome.status) {
        case "conflicted":
            await clashed(engine, repo, outcome.paths);
            return;
        case "fast-forwarded":
        case "merged":
            engine.problems.clear(repo, ["follow", "fetch"]);
            decide(engine, repo, "follow");
            // What came in may be the pull request merged: it goes from the status once nothing is left to review.
            void reviewPullRequest(engine, repo);
            return;
        case "current":
            engine.problems.clear(repo, ["follow", "fetch"]);
            if (before === "fetch-failed") {
                decide(engine, repo, "follow");
            }
            return;
        case "fetch-failed":
            await fetchRefused(engine, repo, outcome.reason);
            return;
        default:
            return;
    }
};

/**
 * One repository's outcome of a round of following the remote, read once the round before it has been. Something merged
 * in sends at once (and retries a waiting problem); the remote answering again after a failed fetch retries what waited
 * on it.
 */
export const followed = (engine: Engine, round: RepoFollow): Promise<void> => {
    const rec = recordOf(engine, round.repo);
    const next = (rec.following ?? Promise.resolve()).then(() => readRound(engine, round));
    // allow(silent-catch): the tail only orders the rounds; a failure reaches whoever told this one, through `next`.
    rec.following = next.catch(() => undefined);
    return next;
};
