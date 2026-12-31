import { z } from "zod";
import { ModelPinSchema } from "./agent.js";

// FILING WHAT ARRIVES (2026-12-29): a downloaded file goes to the workspace folder it belongs in instead of `downloads/`, where
// the model of the job `file-downloads` (model-roles.ts) is sure of one. Where it is only fairly sure the file stays in
// `downloads/` with the folder suggested; otherwise it stays there and nothing is said. A file moves by itself once, as it
// arrives, and never again.

// What a folder is for, in one line. The one thing that decides how well this works: on 54 files with the answers written
// beforehand, d1 2B filed 23 of the 31 that had a folder with these lines, and 5 without, with none filed wrongly either
// way (2026-12-29).
export const FILING_LINE_MAX = 140;
// Files the try-out judges, and how many folders one file is held against: what a decision model's window has room for.
export const FILING_TRIED = 20;
export const FILING_CHOICES = 24;

const folderPath = z.string().min(1).max(1024).describe("A folder of the workspace, from its root.");
const lineField = z.string().trim().max(FILING_LINE_MAX);

export const FilingFolderSchema = z.object({
    path: folderPath,
    line: z.string().optional().describe("What it is for. Absent while nobody said."),
    from: z.enum(["here", "readme"]).optional().describe("Where that line is from: written for filing, or the folder's own README."),
    holds: z.array(z.string()).describe("A few of the files in it, newest first."),
    asks: z
        .enum(["published", "backed-up"])
        .optional()
        .describe("Why files are only suggested for it: what is in it is on the public internet, or goes to its repository's remote."),
    auto: z.boolean().optional().describe("The person said files may go into it by themselves although it is backed up. Never so for a published one."),
});
export type FilingFolder = z.infer<typeof FilingFolderSchema>;

export const FilingRuleSchema = z.object({
    id: z.string(),
    host: z.string().describe("The site the files are from."),
    ext: z.string().describe("Their extension, in lower case, without the dot; empty for files with none."),
    folder: z.string().describe("Where they go: a folder, or `downloads` for files that stay there."),
});
export type FilingRule = z.infer<typeof FilingRuleSchema>;

export const FilingTrialSchema = z.object({
    state: z.enum(["running", "done", "failed"]),
    of: z.number().int().nonnegative().describe("How many files it looks at."),
    looked: z.number().int().nonnegative(),
    changes: z
        .array(
            z.object({
                folder: folderPath,
                before: z.string(),
                after: z.string(),
                width: z.number().optional(),
                strip: z.literal(true).optional(),
            }),
        )
        .optional(),
    filed: z.array(z.object({ folder: z.string(), count: z.number().int().positive() })).describe("Those it is sure of, by folder, most first."),
    suggested: z.number().int().nonnegative(),
    left: z.number().int().nonnegative(),
    error: z.string().optional(),
});
export type FilingTrial = z.infer<typeof FilingTrialSchema>;

export const FilingSchema = z.object({
    on: z.boolean(),
    reformat: z.boolean().optional().describe("Match names and still images to the destination on arrival. Off unless enabled."),
    dismissed: z.boolean().describe("The person put the offer away."),
    model: z
        .object({ id: z.string(), label: z.string(), bytes: z.number().int().positive(), state: z.enum(["missing", "loading", "ready"]) })
        .describe("This sandbox's own decision model, which is asked first, or the one to get where it has none."),
    runsOn: z
        .array(ModelPinSchema.pick({ provider: true, model: true }))
        .describe("The models the job `file-downloads` asks, in order, or would once filing is turned on. Empty is none, and then this sandbox's own is there to get."),
    folders: z.array(FilingFolderSchema).describe("The folders a file can go to, those with a line first."),
    rules: z.array(FilingRuleSchema).describe("What was learned from files the person moved, newest first."),
    writes: z.boolean().describe("A model that writes text is connected, so lines and new folders can be suggested."),
    trial: FilingTrialSchema.optional().describe("The try-out on what is in `downloads/`, while it runs and once it ended."),
});
export type Filing = z.infer<typeof FilingSchema>;

export const FilingChangeSchema = z.object({ on: z.boolean().optional(), reformat: z.boolean().optional(), dismissed: z.boolean().optional() });
export const FilingFolderChangeSchema = z.object({
    path: folderPath,
    line: lineField.optional().describe("What the folder is for; empty takes the line away."),
    auto: z.boolean().optional().describe("Whether files go into it by themselves although it is backed up."),
});

export const FileDownloadSchema = z.object({
    path: z.string().min(1).max(4096).describe("The file, by the `path` `downloads.list` gives it, or the `id` of one on the PC."),
    folder: folderPath.describe("Where it goes; `downloads` puts it back there."),
});
export const FiledDownloadSchema = z.object({
    path: z.string().describe("Where the file is now."),
    rule: FilingRuleSchema.optional().describe("What was learned from it: the next such file goes the same way."),
});
export type FiledDownload = z.infer<typeof FiledDownloadSchema>;

export const FilingMovedSchema = z.object({ moved: z.number().int().nonnegative() });

export const NewFolderSchema = z.object({
    folder: folderPath,
    line: z.string().trim().min(1).max(FILING_LINE_MAX),
    files: z.array(z.string().min(1).max(4096)).min(1).max(100).describe("The files of `downloads/` that go into it, by the `path` `downloads.list` gives each, or the `id` of one on the PC."),
});
export type NewFolder = z.infer<typeof NewFolderSchema>;
export const NewFoldersSchema = z.object({ folders: z.array(NewFolderSchema) });
