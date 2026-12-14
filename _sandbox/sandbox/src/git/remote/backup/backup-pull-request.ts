import type { PullRequestRef } from "@intentic/sandbox-contract/schemas/git/backup";
import { type Engine, recordOf, situationOf, touch } from "./backup-engine.js";
import { remoteUrlOf } from "./backup-position.js";
import { compareRef, laneOf, pendingReview, pullRequestText } from "./backup-review.js";

// THE PULL REQUEST OF A REPOSITORY BACKED UP AS ONE (settings `backupDestination: "pull-request"`, backup-review.ts):
// read again after every push that went, every round of following the remote that brought something in, and once at
// boot; the status shows what it last found (RepoBackup.pullRequest). The host is asked only when the review branch has
// something to review (backup-review.ts pendingReview): once its work is merged, by a merge commit or a squash, there is
// none, and the pull request goes from the status rather than a new one being opened for work already in.

// The pull request the review branch needs now, or undefined when it needs none (another destination, a branch that
// tracks nothing, nothing to review, a remote with no web page).
const needed = async (engine: Engine, repo: string): Promise<PullRequestRef | undefined> => {
    const { settings } = await situationOf(engine);
    if (settings.backupDestination !== "pull-request") {
        return undefined;
    }
    const dir = engine.mainDir(repo);
    const lane = laneOf(await engine.position(dir, true));
    if (lane === undefined) {
        return undefined;
    }
    const pending = await pendingReview(dir, lane);
    const remoteUrl = pending === undefined ? undefined : await remoteUrlOf(dir, lane.remote);
    if (pending === undefined || remoteUrl === undefined) {
        return undefined;
    }
    const ask = { remoteUrl, branch: lane.review, base: lane.base, ...pullRequestText(pending) };
    return engine.pullRequests === undefined ? compareRef(ask) : engine.pullRequests(ask);
};

/**
 * Reads the repository's pull request again, one read at a time, and tells the editors when it moved. Never throws: a
 * read that fails keeps the one last found, and is the log's.
 */
export const reviewPullRequest = (engine: Engine, repo: string): Promise<void> => {
    const rec = recordOf(engine, repo);
    const next = (rec.reviewing ?? Promise.resolve())
        .then(async () => {
            const found = await needed(engine, repo);
            if (found === undefined) {
                delete rec.pullRequest;
            } else {
                rec.pullRequest = found;
            }
        })
        .catch((error: Error) => engine.deps.logger.warn({ err: error, repo }, "backup: reading the pull request failed"))
        .finally(() => touch(engine, repo));
    rec.reviewing = next;
    return next;
};
