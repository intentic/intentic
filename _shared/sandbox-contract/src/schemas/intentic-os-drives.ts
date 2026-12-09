import { z } from "zod";

// THE DRIVES A PERSON PLUGS INTO AN INTENTIC OS MACHINE, as `ic os drives` says them (_hosts/README.md, "Settings"): the
// shapes of its answers, and the device and paths a caller hands it, checked before they reach its command line. Apart
// from intentic-os.ts, which re-exports all of it and holds the argv builders (`icOsDrive…Args`), so it stays a size a
// reader takes in at once. golden/intentic-os.json holds an example of every answer.

// A drive's device as ic takes it: `/dev/` and a name, nothing that walks out of /dev or reads as a flag.
const BLOCK_DEVICE = /^\/dev\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const IntenticOsBlockDeviceSchema = z.string().regex(BLOCK_DEVICE, "a drive's device, like /dev/sdb1");
// A folder inside the sandbox's /work: relative, no `..`, no leading slash or hyphen.
export const IntenticOsImportPathSchema = z
    .string()
    .min(1)
    .max(255)
    .refine(
        (path) => !path.startsWith("/") && !path.startsWith("-") && path.split("/").every((part) => part !== ".." && part !== "." && part !== ""),
        "a folder inside the sandbox's /work, like Photos/2026",
    );
// A folder or file on a removable drive, from its top: relative, no `.` or `..` part, no empty part, nothing that would
// reach ic as a flag. `ic os drives files --path` lists it; `ic os drives import --from` copies just it. ic also refuses
// one that leads off the drive through a link.
export const IntenticOsDrivePathSchema = z
    .string()
    .min(1)
    .max(1024)
    .refine(
        (path) =>
            !path.startsWith("/") &&
            !path.startsWith("-") &&
            !path.includes("\0") &&
            path.split("/").every((part) => part !== ".." && part !== "." && part !== ""),
        "a folder or file on the drive, from its top, like DCIM/100CANON",
    );

// What kind of removable drive: a USB stick or disk, or a memory card in a card reader.
export const IntenticOsDriveKindSchema = z.enum(["usb", "card", "other"]);
export type IntenticOsDriveKind = z.infer<typeof IntenticOsDriveKindSchema>;

// One removable drive's filesystem (a partition, or the whole stick when it has none) as `ic os drives list --json`
// says it: `device` is what the other drive verbs take, `label` the name it was given (null for none), `size` in bytes,
// `filesystem` as Linux names it (`vfat`, `exfat`, `ntfs`, `ext4`), `mountedAt` where it is open (null while it is
// not), `model` what the drive says it is. The machine's own disks are never listed.
export const IntenticOsDriveSchema = z.object({
    device: z.string(),
    label: z.string().nullable(),
    size: z.number().int().nonnegative(),
    filesystem: z.string().nullable(),
    mountedAt: z.string().nullable(),
    readOnly: z.boolean(),
    model: z.string().nullable(),
    kind: IntenticOsDriveKindSchema,
});
export type IntenticOsDrive = z.infer<typeof IntenticOsDriveSchema>;
export const IntenticOsDrivesSchema = z.object({ drives: z.array(IntenticOsDriveSchema) });
export type IntenticOsDrives = z.infer<typeof IntenticOsDrivesSchema>;

// `ic os drives import … --json` prints one of these every few seconds while it copies, then the result last.
export const IntenticOsDriveImportProgressSchema = z.object({
    progress: z.object({ bytes: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
});
export type IntenticOsDriveImportProgress = z.infer<typeof IntenticOsDriveImportProgressSchema>;

// What was copied: from which drive, into which sandbox, the folder inside it (`/work/Imports/<label>-<date>`), and how
// many bytes in how many files.
export const IntenticOsDriveImportSchema = z.object({
    device: z.string(),
    sandbox: z.string(),
    path: z.string(),
    bytes: z.number().int().nonnegative(),
    files: z.number().int().nonnegative(),
});
export type IntenticOsDriveImport = z.infer<typeof IntenticOsDriveImportSchema>;

// WHAT IS ON A DRIVE (2026-12-09), one folder at a time: `ic os drives files <device> [--path <folder>] --json`. ic opens
// the drive read-only when it is not open already and leaves it open (read-only, so pulling it out loses nothing; Eject
// closes it), so going from folder to folder is quick. `path` is the folder inside the drive (`""` at its top, else like
// `DCIM/100CANON`), `mountedAt` where the drive is open. Each entry is a `folder`, a `file` (with its `size` in bytes),
// a symbolic `link` (never followed: neither listed into nor copied through), or `other` (a device, a pipe); `modified`
// is when it last changed, in milliseconds since the epoch, null where the drive does not say. `hidden` is what a file
// manager hides: a dot file, and what Windows and macOS keep on a stick for themselves (`System Volume Information`,
// `$RECYCLE.BIN`, `.Trashes`). Folders come first, then by name as a person sorts them (`IMG_2` before `IMG_10`); past
// 5,000 entries the rest are left out and `truncated` says so.
export const IntenticOsDriveEntryKindSchema = z.enum(["folder", "file", "link", "other"]);
export type IntenticOsDriveEntryKind = z.infer<typeof IntenticOsDriveEntryKindSchema>;
export const IntenticOsDriveEntrySchema = z.object({
    name: z.string().min(1),
    kind: IntenticOsDriveEntryKindSchema,
    size: z.number().int().nonnegative().nullable(),
    modified: z.number().int().nonnegative().nullable(),
    hidden: z.boolean(),
});
export type IntenticOsDriveEntry = z.infer<typeof IntenticOsDriveEntrySchema>;
export const IntenticOsDriveFilesSchema = z.object({
    device: z.string(),
    mountedAt: z.string(),
    path: z.string(),
    entries: z.array(IntenticOsDriveEntrySchema),
    truncated: z.boolean(),
});
export type IntenticOsDriveFiles = z.infer<typeof IntenticOsDriveFilesSchema>;
