import { z } from "zod";
import { FileDiffSchema } from "../history.js";
import { GitDiffSideSchema } from "./git.js";
import { GitRepoParamSchema } from "./git-view.js";

// Several files' diffs in one answer, for a review that reads ahead of the click: a request a file cost a connection and
// two or more git processes each, so a sixty-row review was never in hand by the time somebody pressed a row. A file the
// reader has pressed and does not have is still asked for alone (`git.fileDiff`, `agents.fileDiff`).

// Files one ask may name. The answer is bounded by size as well, so most of a longer list would only be asked for again.
export const MAX_FILE_DIFFS = 48;

const PathSchema = z.string().min(1).describe("The file, relative to the repository root.");

export const GitFileDiffsSchema = GitRepoParamSchema.extend({
    files: z
        .array(z.object({ path: PathSchema, side: GitDiffSideSchema.describe("Which comparison, as for one file's diff.") }))
        .min(1)
        .max(MAX_FILE_DIFFS)
        .describe("Which files, the ones wanted first at the front."),
});
export type GitFileDiffs = z.infer<typeof GitFileDiffsSchema>;

export const AgentFileDiffsSchema = z.object({
    id: z.string().min(1).describe("Which conversation."),
    repo: z.string().min(1).describe("Which repository."),
    paths: z.array(PathSchema).min(1).max(MAX_FILE_DIFFS).describe("Which files, the ones wanted first at the front."),
});

// By place, not by name: one path can be asked for on two sides.
export const FileDiffsSchema = z.object({
    diffs: z
        .array(z.object({ diff: FileDiffSchema.optional().describe("Absent when it is too large to send among others, or cannot be read. Ask for it alone.") }))
        .describe("One entry per file asked for, in the order asked, stopping early when the answer is full. Ask again for the files past the last one."),
});
export type FileDiffs = z.infer<typeof FileDiffsSchema>;
