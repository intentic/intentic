import { z } from "zod";
import { accessFolder, accessFolderRefusal } from "../policy/fence-paths.js";
import { WorkspaceSearchResultSchema } from "./workspace/workspace-search.js";

// SHARED FILES BETWEEN SANDBOXES (2026-12-14). One sandbox keeps folders as the source of truth and lets a contact read,
// search and change them, held to the contact's `files` grant and, for a person-scoped contact, to that person's own
// folders there; the contact's side keeps a read-only mirror of what it may read, and changes the files only by calling.
// Here: the grant's terms, the four calls' shapes, the mirror's status as the
// Contacts tab reads it, and every limit. Re-exported from schemas/s2s.ts.

/* THE GRANT */

export const S2S_FILES_FOLDERS_MAX = 50;

// One folder shared: what an access may name (policy/fence-paths.ts), written plainly. Checked rather than rewritten: a
// transform would make the route's wire shape inexpressible, and two builds compare surfaces by that shape.
const SharedFolderSchema = z
    .string()
    .min(1)
    .max(200)
    .refine((folder) => accessFolderRefusal(accessFolder(folder)) === undefined, {
        message: "a shared folder is inside the workspace, and is neither the workspace itself nor the sandbox's own configuration or public outbox",
    });

export const S2sFilesGrantSchema = z
    .object({
        folders: z
            .array(SharedFolderSchema)
            .min(1)
            .max(S2S_FILES_FOLDERS_MAX)
            .describe(
                "The folders shared, workspace-relative. Never the whole workspace: naming them is the grant. A person-scoped contact reaches only what of them its person may see here.",
            ),
        write: z
            .boolean()
            .default(false)
            .describe("Whether the contact may change files in those folders too; a person-scoped one still only where its person may edit here."),
    })
    .describe("Folders this sandbox shares with the contact: listed, read, searched, and with `write` changed, by call.");
export type S2sFilesGrant = z.infer<typeof S2sFilesGrantSchema>;

/* LIMITS: what one call carries. Past them a caller asks again for the rest (a listing never: see truncated). */

// Files one listing answers. A sharing sandbox holding more under the folders answers `truncated`, and a mirror stops there.
export const S2S_FILES_LIST_MAX = 20_000;
// The bytes of file content one read answers or one write carries, before base64.
export const S2S_FILES_BYTES_MAX = 6 * 1024 * 1024;
const BASE64_MAX_CHARS = Math.ceil(S2S_FILES_BYTES_MAX / 3) * 4;
export const S2S_FILES_READS_MAX = 200;
export const S2S_FILES_CHANGES_MAX = 100;
export const S2S_FILES_EDITS_MAX = 50;
export const S2S_FILES_NOTE_MAX = 500;

/* SHAPES SHARED BY THE CALLS */

export const S2sFileSha256Schema = z
    .string()
    .regex(/^[0-9a-f]{64}$/u)
    .describe("SHA-256 of the file's bytes in lowercase hex, as `sha256sum` prints it.");

// Checked for what it may name on the sharing side (inside the contact's folders, never a `.git`, never the sandbox's own
// configuration) and on the mirroring side (inside the mirror): here only its size.
export const S2sFilePathSchema = z.string().min(1).max(1024).describe("A file, workspace-relative, with forward slashes.");

const fileData = z.string().max(BASE64_MAX_CHARS).describe("The bytes, base64.");

/* files.list: every file the contact may read, with what each holds. */

export const S2sFilesListInputSchema = z.object({});

export const S2sFileEntrySchema = z.object({
    path: S2sFilePathSchema,
    size: z.number().int().nonnegative(),
    sha256: S2sFileSha256Schema,
});
export type S2sFileEntry = z.infer<typeof S2sFileEntrySchema>;

export const S2sFilesListSchema = z.object({
    folders: z.array(z.string()).describe("What the contact may read here now: the grant's folders, held to what its person may see."),
    writable: z.array(z.string()).describe("Where it may change files now: empty when the grant is read-only or its person edits nothing here."),
    files: z.array(S2sFileEntrySchema).max(S2S_FILES_LIST_MAX).describe("Each file under those folders, by path."),
    truncated: z.boolean().describe("The folders hold more files than one listing carries: the list stops there."),
});
export type S2sFilesList = z.infer<typeof S2sFilesListSchema>;

/* files.read: files' bytes, a part at a time for a large one. */

export const S2sFileReadSchema = z.object({
    path: S2sFilePathSchema,
    offset: z.number().int().nonnegative().optional().describe("Where to start, in bytes; absent, at the start."),
    length: z.number().int().min(1).max(S2S_FILES_BYTES_MAX).optional().describe("How many bytes at most; absent, the rest."),
});
export const S2sFilesReadInputSchema = z.object({ reads: z.array(S2sFileReadSchema).min(1).max(S2S_FILES_READS_MAX) });
export type S2sFilesReadInput = z.infer<typeof S2sFilesReadInputSchema>;

export const S2sFileReadAnswerSchema = z.discriminatedUnion("present", [
    z.object({ path: S2sFilePathSchema, present: z.literal(false) }),
    z.object({
        path: S2sFilePathSchema,
        present: z.literal(true),
        size: z.number().int().nonnegative().describe("The whole file's size."),
        sha256: S2sFileSha256Schema.describe("The whole file's, as it stood when this part was read: a reader assembling parts checks the result against it."),
        offset: z.number().int().nonnegative(),
        data: fileData,
    }),
]);
export type S2sFileReadAnswer = z.infer<typeof S2sFileReadAnswerSchema>;

export const S2sFilesReadSchema = z.object({
    files: z
        .array(S2sFileReadAnswerSchema)
        .describe(
            "The reads in the order asked, as many as fit in one answer (S2S_FILES_BYTES_MAX): fewer than asked, or a part shorter than asked, and the caller asks again from where it stopped.",
        ),
});
export type S2sFilesRead = z.infer<typeof S2sFilesReadSchema>;

/* files.search: the sharing sandbox's own text search, over what the contact may read. */

export const S2sFilesSearchInputSchema = z.object({
    query: z.string().min(2).max(512).describe("Plain words or a pattern."),
    folder: z.string().max(512).optional().describe("Only inside this folder, workspace-relative."),
    literal: z.boolean().optional(),
    word: z.boolean().optional(),
    caseSensitive: z.boolean().optional(),
    include: z.string().max(512).optional().describe("Files to include: comma-separated globs, a leading ! excludes."),
    after: z.string().max(400).optional().describe("The cursor a previous page answered."),
});
export type S2sFilesSearchInput = z.infer<typeof S2sFilesSearchInputSchema>;

/* files.write: changes checked together against what the files hold now, then written. */

export const S2sFileEditSchema = z.object({
    old: z.string().min(1).describe("Text the file holds now, exactly once unless `all`."),
    new: z.string().describe("What it becomes."),
    all: z.boolean().optional().describe("Replace every occurrence rather than the one."),
});

export const S2sFileChangeSchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("create"), path: S2sFilePathSchema, data: fileData }).describe("A new file; refused when one is there."),
    z
        .object({ op: z.literal("replace"), path: S2sFilePathSchema, base: S2sFileSha256Schema, data: fileData })
        .describe("The whole file, replaced; refused unless it still holds `base`."),
    z
        .object({ op: z.literal("edit"), path: S2sFilePathSchema, edits: z.array(S2sFileEditSchema).min(1).max(S2S_FILES_EDITS_MAX) })
        .describe("Text edits applied in order to what the file holds now; refused when one does not find its text."),
    z
        .object({ op: z.literal("delete"), path: S2sFilePathSchema, base: S2sFileSha256Schema })
        .describe("The file removed into the sharing sandbox's trash; refused unless it still holds `base`."),
]);
export type S2sFileChange = z.infer<typeof S2sFileChangeSchema>;

export const S2sFilesWriteInputSchema = z.object({
    changes: z.array(S2sFileChangeSchema).min(1).max(S2S_FILES_CHANGES_MAX).describe("Each file once."),
    note: z.string().max(S2S_FILES_NOTE_MAX).optional().describe("Why, in a line: kept with the change in the sharing sandbox's audit trail."),
});
export type S2sFilesWriteInput = z.infer<typeof S2sFilesWriteInputSchema>;

export const S2sFileConflictSchema = z.object({
    path: S2sFilePathSchema,
    reason: z
        .enum(["exists", "missing", "changed", "not-text", "edit-missing", "edit-ambiguous"])
        .describe(
            "exists: a create found a file there. missing: no file to change. changed: it no longer holds the base. not-text: an edit met bytes that are not UTF-8. edit-missing: an edit's text is not in it. edit-ambiguous: an edit's text is in it more than once and `all` was not asked.",
        ),
    sha256: S2sFileSha256Schema.optional().describe("What the file holds now, when there is one."),
    edit: z.number().int().nonnegative().optional().describe("Which of its edits, from 0, for an edit that did not apply."),
});
export type S2sFileConflict = z.infer<typeof S2sFileConflictSchema>;

export const S2sFilesWriteSchema = z.discriminatedUnion("written", [
    z.object({
        written: z.literal(true),
        files: z.array(z.object({ path: S2sFilePathSchema, sha256: S2sFileSha256Schema.nullable().describe("What it holds now; null once deleted.") })),
    }),
    z.object({
        written: z.literal(false),
        conflicts: z.array(S2sFileConflictSchema).min(1).describe("Why nothing was written: every change is checked before any is made."),
    }),
]);
export type S2sFilesWrite = z.infer<typeof S2sFilesWriteSchema>;

/** The four calls' shapes, under the `files` grant (S2S_CALLS, s2s-wire.ts). */
export const S2S_FILES_CALLS = {
    "files.list": { grant: "files", input: S2sFilesListInputSchema, output: S2sFilesListSchema },
    "files.read": { grant: "files", input: S2sFilesReadInputSchema, output: S2sFilesReadSchema },
    "files.search": { grant: "files", input: S2sFilesSearchInputSchema, output: WorkspaceSearchResultSchema },
    "files.write": { grant: "files", input: S2sFilesWriteInputSchema, output: S2sFilesWriteSchema },
} as const;

/* THE MIRROR, as the mirroring side shows it (S2sContact `mirror`). */

// The most a mirror holds on this side's disk, in all: past it, the mirror stays as it was (`too-large`).
export const S2S_MIRROR_BYTES_MAX = 2 * 1024 * 1024 * 1024;

export const S2sMirrorStateSchema = z
    .enum(["syncing", "synced", "unreachable", "refused", "too-large", "held-back", "failed"])
    .describe(
        "syncing: catching up now. synced: as the sharing sandbox last listed it. unreachable: that sandbox did not answer; the mirror stays as it was. refused: that sandbox no longer lets this one read them (the grant or its person's access there changed), so the mirror was removed. too-large: it shares more files or bytes than a mirror holds; the mirror stays as it was, and search_files still reaches everything. held-back: the files are one person's to read and that person does not own this sandbox, so they are not copied where others here could read them; search_files and read_files still reach them for that person's turns. failed: this side could not keep the mirror (its folder, its disk, an answer it could not use); the mirror stays as it was.",
    );
export type S2sMirrorState = z.infer<typeof S2sMirrorStateSchema>;

export const S2sMirrorStatusSchema = z.object({
    state: S2sMirrorStateSchema,
    dir: z.string().optional().describe("Where the mirror is, workspace-relative (refs/mirrors/<name>); absent while none is kept."),
    files: z.number().int().nonnegative(),
    bytes: z.number().int().nonnegative(),
    syncedAt: z.number().int().optional().describe("When it last matched the sharing sandbox, in epoch milliseconds."),
    error: z.string().max(500).optional().describe("Why it is not synced, in words."),
    reverted: z
        .number()
        .int()
        .nonnegative()
        .optional()
        .describe("Files changed inside the mirror that its last sync put back as the sharing sandbox holds them; each changed copy went to the trash."),
});
export type S2sMirrorStatus = z.infer<typeof S2sMirrorStatusSchema>;
