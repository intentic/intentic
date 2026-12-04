import { z } from "zod";

// Which version of one file's change a row describes, for an agent's review and its history rows only (the daemon's
// conversations/land/review/review-revisions.ts). The reader's "reviewed" mark is held against it (the editor's
// reviewMarks.ts), so an edit that leaves a file's line counts as they were still reads as changed since it was reviewed.
export const ChangeRevisionSchema = z
    .string()
    .describe(
        "Which version of this change the row describes: it moves whenever either side of the file's diff does, an edit that keeps the line counts included, so a file marked reviewed is known to have changed since. Opaque, compared only for equality. Set on an agent's review and history rows only, and absent from a daemon older than the field.",
    );
