import { z } from "zod";

// One changed path as every change list reads it, and git's words for what happened to it. Apart from git.ts, which
// re-exports all of it, so its size cap holds.

// Git's vocabulary for what happened to a file, the one every change list, diff tab and status letter reads. Conflicted is
// git's unmerged state (`U`), not a kind of modification.
export const ChangeStatusSchema = z.enum(["added", "modified", "deleted", "renamed", "type-changed", "conflicted"]);
export type ChangeStatus = z.infer<typeof ChangeStatusSchema>;
// What a recorded repository inside another one is to it. `submodule`: its .gitmodules declares it, the owner's own on
// purpose. `embedded`: declared nowhere, which is what `git add -A` makes of a checkout someone copied or cloned in
// (GitHub issue #69): no clone can fill it, and only stopping tracking it (`stopTracking`) clears its row for good.
export const GitlinkKindSchema = z
    .enum(["submodule", "embedded"])
    .describe(
        "Whether the repository's .gitmodules declares it (`submodule`, kept on purpose) or nothing does (`embedded`: a checkout copied or cloned in, which no clone of this repository can fill, and which stopping tracking it clears).",
    );
export type GitlinkKind = z.infer<typeof GitlinkKindSchema>;
// One change to a file, by its forward-slash path: an uncommitted working-tree change, an agent worktree's delta vs its
// base, or a file in a commit. `additions`/`deletions` are numstat counts, absent for binary or untracked files.
export const GitChangeSchema = z.object({
    path: z.string().describe("The path, relative to the repository root. For a rename this is the new one."),
    // Git's unmerged state (`U`): stages 2/3 hold "ours"/"theirs", no stage 0 to commit.
    status: ChangeStatusSchema.describe(
        "What happened to it. Conflicted is not a kind of edit: nothing can be committed anywhere in the repository while one exists.",
    ),
    from: z.string().optional().describe("Where a renamed file came from."),
    additions: z
        .number()
        .optional()
        .describe("Lines added. Absent for a binary file, and for an untracked one, which has nothing to compare against."),
    deletions: z.number().optional().describe("Lines removed. Absent for the same reasons additions is."),
    // Precomputed once and shipped with the list, so a row's number never changes under the reader as it renders.
    code: z
        .object({ additions: z.number(), deletions: z.number() })
        .optional()
        .describe(
            "The same +/− with every comment stripped from both sides, which is what a review shows beside a diff that opens on code alone. Absent when the file cannot be read that way (binary, too large, or a language this build ships no grammar for): git's own counts above are then the reading.",
        ),
    repository: GitlinkKindSchema.optional().describe(
        "Set when this path is a git repository of its own that this one records only as a pointer to one of its commits (a gitlink), never as files. Edits inside it are committed in it, not here, so a commit here can only move the pointer. Absent for an ordinary file.",
    ),
});
export type GitChange = z.infer<typeof GitChangeSchema>;
