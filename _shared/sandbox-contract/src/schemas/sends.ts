import { z } from "zod";
import { S2sRefSchema,S2sChatIdSchema } from "./s2s-identity.js";
import { S2S_MESSAGE_TEXT_MAX, S2S_SUBJECT_MAX, S2sEnvelopeIdSchema } from "./s2s-wire.js";
import { WorkspaceScopeSchema } from "./workspace/workspace-tree.js";

// SENDING FILES ELSEWHERE (2026-12-28), what "Send to…" starts: files from wherever this sandbox can read them, to its own
// Downloads, to another of the person's sandboxes (its Downloads), or to a contact as a message. The daemon carries the
// bytes, so nothing passes through the browser that asked and closing the tab stops nothing. One send is one job: it says
// how far it is until it lands or fails.

// The most files one send carries, a message's own limit. A longer selection goes as one ZIP.
export const SEND_FILES_MAX = 20;
// The most one file may be: what an upload into a workspace takes.
export const SEND_FILE_BYTES_MAX = 10 * 1024 * 1024 * 1024;
// How long an ended send stays listed, for the page that started it to read how it ended.
export const SEND_KEPT_MS = 30 * 60_000;

const nameField = z
    .string()
    .min(1)
    .max(255)
    .refine((name) => !/[/\\\0]/u.test(name) && name !== "." && name !== "..", "a file's own name, without a directory");
const uploadId = z.uuid().describe("The uploader's own name for one file's sending.");

export const SendSourceSchema = z.discriminatedUnion("kind", [
    z
        .object({ kind: z.literal("workspace"), ...WorkspaceScopeSchema.shape, paths: z.array(z.string().min(1).max(4096)).min(1).max(1000) })
        .describe("Files of this workspace, or of a conversation's own copy of it: one file as it is, a folder or several as one ZIP."),
    z.object({ kind: z.literal("message"), message: S2sEnvelopeIdSchema, name: nameField }).describe("A file of a message, received or sent."),
    z.object({ kind: z.literal("computer"), computer: z.string().min(1).max(120), path: z.string().min(1).max(4096) }).describe("A file or folder on a connected computer; a folder goes as one archive."),
    z.object({ kind: z.literal("upload"), upload: uploadId, name: nameField }).describe("A file put here for this one send (POST /sends/upload)."),
]);
export type SendSource = z.infer<typeof SendSourceSchema>;

export const SendTargetSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("here") }).describe("This sandbox's own Downloads."),
    z
        .object({
            kind: z.literal("sandbox"),
            url: z.url().max(2048).describe("Where that sandbox answers."),
            passes: z.array(z.object({ upload: uploadId, pass: z.string().min(1).max(400) })).min(1).max(SEND_FILES_MAX).describe("That sandbox's own pass for each file (`peers.passDownload` there), in order."),
        })
        .describe("The Downloads of another sandbox of the person's."),
    z
        .object({
            kind: z.literal("contact"),
            contact: S2sRefSchema.describe("The contact, by its id here."),
            text: z.string().max(S2S_MESSAGE_TEXT_MAX).default(""),
            thread: S2sRefSchema.optional().describe("The thread it continues; absent opens a new one."),
            subject: z.string().max(S2S_SUBJECT_MAX).optional().describe("The new thread's topic."),
            replyTo: S2sEnvelopeIdSchema.optional(),
            chat: S2sChatIdSchema.optional().describe("The chat there it is for, by its id there."),
        })
        .describe("A contact, as a message."),
]);
export type SendTarget = z.infer<typeof SendTargetSchema>;

export const SendStartSchema = z.object({ sources: z.array(SendSourceSchema).min(1).max(SEND_FILES_MAX), to: SendTargetSchema });
export type SendStart = z.infer<typeof SendStartSchema>;

export const SendJobSchema = z.object({
    id: z.string(),
    state: z.enum(["sending", "sent", "failed", "stopped"]),
    names: z.array(z.string()).describe("What each file is called where it lands, once known; as asked until then."),
    sentBytes: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative().optional().describe("Absent until every file's size is known."),
    startedAt: z.number().int(),
    endedAt: z.number().int().optional(),
    paths: z.array(z.string()).optional().describe("Where the files landed, workspace-relative in the sandbox they went to."),
    message: z.object({ id: S2sEnvelopeIdSchema, thread: S2sRefSchema }).optional().describe("The message they went as."),
    error: z.string().max(500).optional().describe("Why it failed, in words."),
});
export type SendJob = z.infer<typeof SendJobSchema>;
export const SendJobsSchema = z.object({ sends: z.array(SendJobSchema) });
export const SendIdSchema = z.object({ id: z.string().min(1).max(100) });

// POST /sends/upload?upload=&offset=&total=: one part of a file put here for a send, the bytes as the body.
export const SEND_UPLOAD_PART_BYTES = 16 * 1024 * 1024;
export const SendUploadSchema = z.object({ held: z.number().int().nonnegative().describe("How much of it is here.") });

/* DOWNLOADS: everything that arrived in this sandbox, in one list. */

export const DOWNLOADS_LISTED = 100;

export const DownloadOriginSchema = z
    .discriminatedUnion("kind", [
        z.object({ kind: z.literal("web"), host: z.string().optional() }).describe("The sandbox's own browser, off a site."),
        z.object({ kind: z.literal("computer"), name: z.string() }).describe("A connected computer."),
        z.object({ kind: z.literal("sandbox"), name: z.string().optional() }).describe("Another sandbox of the person's, or their own browser."),
        z.object({ kind: z.literal("contact"), contact: z.string(), name: z.string() }).describe("A contact's message."),
    ])
    .describe("Where it came from.");
export type DownloadOrigin = z.infer<typeof DownloadOriginSchema>;

export const DownloadedFileSchema = z.object({
    id: z.string(),
    name: z.string(),
    at: z.number().int().describe("When it arrived, or began to."),
    state: z.enum(["arriving", "here", "failed"]),
    size: z.number().int().nonnegative().optional().describe("The whole file's; absent while nothing said it."),
    received: z.number().int().nonnegative().optional().describe("How much is in, while it arrives."),
    from: DownloadOriginSchema.optional(),
    error: z.string().optional().describe("Why it failed, where there is more to say than that it did."),
    path: z.string().optional().describe("The file, workspace-relative; absent while it arrives and for a message's file."),
    folder: z.string().optional().describe("The folder it was filed in, where that is not `downloads`."),
    suggested: z.string().optional().describe("The folder it seems to belong in, while it is still in `downloads`."),
    sure: z.literal(true).optional().describe("The sandbox is sure of that folder: the file would have gone there by itself as it landed."),
    original: z.string().optional().describe("Original filename before automatic reformatting. The original can be restored."),
    onPc: z.literal(true).optional().describe("It is in the Downloads folder of the PC this sandbox came with, and in no folder of the workspace, so it has no `path`."),
    message: S2sEnvelopeIdSchema.optional().describe("The message that carries it, for a contact's file nobody saved into the workspace."),
});
export type DownloadedFile = z.infer<typeof DownloadedFileSchema>;

/** What the id of one in the PC's Downloads begins with, before when it arrived and its name: `pc:1767171600000/Setup.exe`. The
 *  desktop app writes the same (its browser/downloads/filed.rs). */
export const PC_FILE = "pc:";
/** Whether what names a file means one in the PC's Downloads, which has no path in the workspace. */
export const isPcFile = (id: string): boolean => id.startsWith(PC_FILE);
export const DownloadsListSchema = z.object({ files: z.array(DownloadedFileSchema).max(DOWNLOADS_LISTED).describe("Newest first.") });
export type DownloadsList = z.infer<typeof DownloadsListSchema>;
