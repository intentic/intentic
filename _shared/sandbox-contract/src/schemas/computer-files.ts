import { z } from "zod";

// THE FILES OF A CONNECTED COMPUTER, FOR A PERSON LOOKING FOR ONE (2026-12-28): a folder listed and a file found by name,
// asked of the machine agent over the device link (`listFolder`, `findFiles`, on an agent advertising `file-browse`) and
// of the sandbox by the editor (contracts/computer-files.contract.ts). The machine holds both to the folders and the
// protected places its file tools keep to, and only it knows its own path rules, so every path here is the machine's,
// whole, and the parts of one are named by it (`trail`) rather than cut up by a reader. A file's bytes travel as any copy
// off the computer does (schemas/device-files.ts).

// The most entries one listing carries: folders first, then by name. `total` says how many there are.
export const FOLDER_LISTED_MAX = 2000;
// The most files one search answers with, best first, and how long the computer looks before it answers with what it has.
export const FIND_HITS_MAX = 200;
export const FIND_MS = 10_000;

const DevicePathSchema = z.string().min(1).max(4096);

export const ComputerPlaceSchema = z.object({
    // What the reader's own language calls it; `folder` is an allowed folder with no such name, called by its own.
    kind: z.enum(["home", "desktop", "documents", "downloads", "pictures", "music", "videos", "folder"]),
    name: z.string(),
    path: z.string(),
});
export type ComputerPlace = z.infer<typeof ComputerPlaceSchema>;

export const ComputerEntrySchema = z.object({
    name: z.string(),
    path: z.string(),
    // `other` is a device, a socket or a link that leads nowhere.
    kind: z.enum(["file", "folder", "other"]),
    size: z.number().int().nonnegative().optional().describe("A file's, in bytes."),
    modifiedAt: z.number().optional().describe("Epoch ms."),
    hidden: z.literal(true).optional().describe("A name the computer's own file manager leaves out."),
    closed: z
        .literal(true)
        .optional()
        .describe("This computer keeps the sandbox out of it: a protected place, or a link out of the folders it allows."),
});
export type ComputerEntry = z.infer<typeof ComputerEntrySchema>;

export const ListFolderSchema = z.object({ path: DevicePathSchema.optional().describe("Absent is the first folder the computer allows.") }).strict();
export type ListFolder = z.infer<typeof ListFolderSchema>;

export const FolderListingSchema = z.object({
    places: z.array(ComputerPlaceSchema).describe("The folders the computer allows, and the usual ones inside them."),
    path: z.string(),
    trail: z
        .array(z.object({ name: z.string(), path: z.string() }))
        .min(1)
        .describe("From the allowed folder down to this one, this one last."),
    entries: z.array(ComputerEntrySchema).describe("Folders first, then by name."),
    total: z.number().int().nonnegative().describe("How many the folder holds, however many are listed."),
});
export type FolderListing = z.infer<typeof FolderListingSchema>;

export const FindFilesSchema = z.object({ query: z.string().trim().min(1).max(200) }).strict();
export type FindFiles = z.infer<typeof FindFilesSchema>;

export const FoundFilesSchema = z.object({
    hits: z
        .array(
            ComputerEntrySchema.extend({
                folder: z.string().describe("Where it is, from the allowed folder down, as the computer writes it."),
                folderPath: z.string().describe("That folder's own path, to list it."),
            }),
        )
        .max(FIND_HITS_MAX)
        .describe("Best match first, then newest."),
    stopped: z
        .enum(["time", "many"])
        .optional()
        .describe("Why there may be more: the computer ran out of time, or more matched than one answer carries."),
});
export type FoundFiles = z.infer<typeof FoundFilesSchema>;
export type FoundFile = FoundFiles["hits"][number];

// What the editor asks the sandbox: the same questions, of one connected computer by its connection's key.
const ComputerSchema = z.string().min(1).max(120).describe("The computer's connection key: its card, or `<card>::wsl:<distro>` for a distro on it.");

export const ComputerFolderInputSchema = z.object({
    computer: ComputerSchema,
    path: DevicePathSchema.optional().describe("Absent is the first folder the computer allows."),
});
export const ComputerSearchInputSchema = z.object({ computer: ComputerSchema, query: z.string().trim().min(1).max(200) });
export const ComputerFileInputSchema = z.object({ computer: ComputerSchema, path: DevicePathSchema });
export type ComputerFileInput = z.infer<typeof ComputerFileInputSchema>;
export const ComputerFileTicketSchema = z.object({ ticket: z.string(), expiresAt: z.number() });
