import { z } from "zod";
import { ConversationIdSchema } from "../agent.js";

// What went into the main line lately, across every repository: the History panel's timeline. One entry per commit, with
// what each says about itself; which of them make one row, and what stands out, is the reader's to decide
// (_editor/web models/changes/merged), since a day is the reader's own.

// How far back one answer reaches when nobody says, and at most: a busy sandbox merges sixty commits a day.
export const MERGED_WORK_PAGE = 150;
export const MERGED_WORK_MAX = 1200;

export const MergedWorkQuerySchema = z.object({
    limit: z.coerce
        .number()
        .int()
        .positive()
        .max(MERGED_WORK_MAX)
        .optional()
        .describe("How many commits to return, newest first across all repositories. Ask for more to reach further back."),
});

export const MergedSessionSchema = z.object({
    id: ConversationIdSchema.describe("The session, by the commit's Conversation-Id trailer."),
    title: z.string().optional().describe("What the session is called. Absent for a private one, and for one that is gone."),
});
export type MergedSession = z.infer<typeof MergedSessionSchema>;

export const MergedCommitSchema = z.object({
    repo: z.string().describe('Which repository: "root" for the workspace itself, else its folder.'),
    sha: z.string().describe("The commit, in full."),
    at: z.number().describe("When it was made, in milliseconds."),
    subject: z.string().describe("The commit's subject line, as written."),
    note: z.string().optional().describe("What someone using this would notice, in one sentence: its Release-Note trailer. Absent where nobody would."),
    breaking: z.string().optional().describe("What stops working for them: its Breaking-Note trailer."),
    author: z.string().optional().describe("The person or program it names as its author. Absent where that is the sandbox itself, which is who an agent commits as."),
    bot: z.boolean().optional().describe("The author is a program of the forge's (a formatter, a dependency bump), not a person or an agent."),
    own: z.boolean().optional().describe("The owner's own edits to the workspace, which the sandbox saved for them: no session made these."),
    sessions: z
        .array(MergedSessionSchema)
        .describe("The sessions whose work it carries: one for a session's own merge, several where one commit took in several, none for a commit nobody's session made."),
    files: z.number().int().nonnegative().describe("How many files it changed."),
    additions: z.number().int().nonnegative().describe("Lines added, leaving out generated files (lockfiles, built bundles)."),
    deletions: z.number().int().nonnegative().describe("Lines removed, leaving out generated files."),
    tags: z.array(z.string()).optional().describe("The tags sitting on it, which is where a version was released."),
    reverts: z.string().optional().describe("The commit this one takes back, in full."),
});
export type MergedCommit = z.infer<typeof MergedCommitSchema>;

export const MergedWorkSchema = z.object({
    commits: z.array(MergedCommitSchema).describe("The commits on each repository's checked-out line, newest first. Merge commits are left out: what they brought in is listed itself."),
    hasMore: z.boolean().describe("There is older work behind these."),
});
export type MergedWork = z.infer<typeof MergedWorkSchema>;
