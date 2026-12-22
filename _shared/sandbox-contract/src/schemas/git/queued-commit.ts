import { z } from "zod";
import { ConversationIdSchema } from "../agent.js";
import { GitViewQuerySchema, GitViewSchema } from "./git-view.js";

// A COMMIT PRESSED BEFORE ITS MESSAGE EXISTS, held by the sandbox. Under a lit chip in the Changes panel the message is
// the one a model is still writing for that conversation's landed work; the press means "commit whatever it writes".
// The editor used to hold that promise itself, so a reload, a second window or another device never saw it and closing
// the tab took it back. The sandbox now keeps it: it commits the moment the message is written, with its own git, and
// says how that went to every window, one that connects later included. Memory only: a restart forgets it, as it
// forgets the drafting the commit waits on.

// Where the queued commit stands. `waiting` for the message, `committing` it, then how it ended: `committed`, `withdrawn`
// (what it waited for went away), `refused` (a guard at the moment it would have committed), or `failed` (git refused).
export const QueuedCommitStateSchema = z.enum(["waiting", "committing", "committed", "withdrawn", "refused", "failed"]);
export type QueuedCommitState = z.infer<typeof QueuedCommitStateSchema>;

// Why it ended without a commit.
// unwritten: the drafting ended with no message (it failed, or found nothing left to describe).
// gone: the conversation it waited on, or the copy it was pressed in, was discarded.
// conflicts: a repository it would record holds an unmerged path.
// nothing-staged: none of its repositories had anything staged by the time the message came.
// not-landed: the land it was pressed during was refused, so the work it was to commit never reached the tree.
export const QueuedCommitWhySchema = z.enum(["unwritten", "gone", "conflicts", "nothing-staged", "not-landed"]);
export type QueuedCommitWhy = z.infer<typeof QueuedCommitWhySchema>;

export const QueuedCommitSchema = z.object({
    id: z.string().describe("This queued commit, for taking it back or putting its outcome away."),
    view: GitViewSchema.optional().describe("The copy it commits in: a conversation's private copy or a branch. Absent for the shared workspace."),
    origin: ConversationIdSchema.describe("The conversation whose commit message it waits for: the one whose landed work is staged."),
    repos: z.array(z.string()).describe("The repositories it records, as staged when it was pressed. Empty while `landing`: which ones is known once the work is in."),
    landing: z.boolean().optional().describe("True while the conversation's work is still on its way into the copy, or being staged there. It waits for the message after that."),
    queuedAt: z.number().describe("When it was pressed, in milliseconds."),
    by: z.string().optional().describe("Who pressed it. Absent when the sandbox signs nobody in."),
    state: QueuedCommitStateSchema.describe("Waiting for the message, committing, or how it ended."),
    why: QueuedCommitWhySchema.optional().describe("Why it ended without a commit, for `withdrawn` and `refused`."),
    reason: z.string().optional().describe("Git's own words, for `failed`."),
    message: z.string().optional().describe("The message it committed with, once `committed`."),
    settledAt: z.number().optional().describe("When it ended, in milliseconds."),
});
export type QueuedCommit = z.infer<typeof QueuedCommitSchema>;

export const QueueCommitSchema = GitViewQuerySchema.extend({
    origin: ConversationIdSchema.describe("The conversation whose commit message is being written, and which it commits with."),
    repos: z.array(z.string()).min(1).describe("The repositories to record: those with something staged when it was pressed."),
});
export type QueueCommit = z.infer<typeof QueueCommitSchema>;

// THE SAME PRESS, MADE WHILE THE WORK IS STILL LANDING (2026-12-22): "stage what this conversation brings in and commit
// it". Which repositories that is, and what is in them, is known only once the land has ended.
export const QueueLandingCommitSchema = GitViewQuerySchema.extend({
    origin: ConversationIdSchema.describe("The conversation whose land is under way: its files are staged and committed."),
    message: z.string().min(1).optional().describe("The message to commit with. Absent to use the one written for the landed work once it is ready."),
});
export type QueueLandingCommit = z.infer<typeof QueueLandingCommitSchema>;

export const QueuedCommitsSchema = z.object({
    commits: z.array(QueuedCommitSchema).describe("Every queued commit still waiting, and how the recent ones ended, oldest first."),
});
export type QueuedCommits = z.infer<typeof QueuedCommitsSchema>;

export const QueuedCommitDropSchema = z.object({ id: z.string().describe("The queued commit.") });
