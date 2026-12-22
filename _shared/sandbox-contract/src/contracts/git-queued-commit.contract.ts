import { procedure } from "../protocol/route-meta.js";
import { GitViewQuerySchema } from "../schemas/git/git-view.js";
import { QueueCommitSchema, QueueLandingCommitSchema, QueuedCommitDropSchema, QueuedCommitSchema, QueuedCommitsSchema } from "../schemas/git/queued-commit.js";
import { OkSchema } from "../schemas/shared.js";

// The commit pressed before its message exists (schemas/git/queued-commit.ts), spread into `gitContract` under its own
// keys (`git.queueCommit`, `git.queueLandingCommit`, `git.queuedCommits`, `git.dropQueuedCommit`); a file of their own so the git contract stays
// readable.
export const gitQueuedCommitContract = {
    queueCommit: procedure
        .route({
            method: "POST",
            path: "/git/queued-commits",
            summary: "Commit once the message is written",
            description:
                "Commits what is staged in the named repositories the moment the commit message being written for that conversation's landed work is ready, with that message, whether or not anybody is still looking. One per copy: queuing again in the same copy replaces the one waiting there. If the message is already written it commits at once. Read `queuedCommits` for how it went.",
        })
        .input(QueueCommitSchema)
        .output(QueuedCommitSchema),
    queueLandingCommit: procedure
        .route({
            method: "POST",
            path: "/git/queued-commits/landing",
            summary: "Commit once the work has landed",
            description:
                "For a conversation whose work is landing now: waits for the land to end, stages that conversation's files in every repository it reached, and commits what is staged there with the message given, or else with the one written for the landed work once it is ready. A refused land withdraws it. It takes the one place a copy has, like `queueCommit`, and is read and taken back the same way. If the work has already landed it starts at once.",
        })
        .input(QueueLandingCommitSchema)
        .output(QueuedCommitSchema),
    queuedCommits: procedure
        .route({
            method: "GET",
            path: "/git/queued-commits",
            summary: "Commits waiting on their message",
            description:
                "Every commit still waiting for its message, in any copy, and how the recent ones ended: committed, withdrawn because what it waited for went away, refused at the moment it would have committed, or refused by git. An ending stays until it is put away or replaced, so a window opened later still hears it.",
        })
        .input(GitViewQuerySchema.optional())
        .output(QueuedCommitsSchema),
    dropQueuedCommit: procedure
        .route({
            method: "POST",
            path: "/git/queued-commits/drop",
            summary: "Take back a queued commit",
            description:
                "Takes back a commit still waiting for its message, or puts away the account of one that has ended. Refused while it is committing, which is past taking back.",
        })
        .input(QueuedCommitDropSchema)
        .output(OkSchema),
};
