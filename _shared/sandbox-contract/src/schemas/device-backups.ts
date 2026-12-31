import { errorMessage } from "@intentic/base/errors";
import { z } from "zod";
import type { DeviceSandboxOp } from "./devices.js";

/* THE BACKUP OPS (devices.ts DeviceSandboxOpSchema, 2026-12-15): backups onto a drive and back (ic's
sandbox/backup_drive.rs, backup_kit.rs), each with the flow's `backup` object, sent only to an agent advertising
`backup-drive` (`restore-create` for the last). `backup-to` backs one sandbox (`slug`) up into `backup.folder`; the four
machine-wide ones take `slug: "*"`: `backups-in` lists the drive backups `backup.folder` holds, `backup-kit` seals every
key there under `backup.passphrase` and answers the sealed kit, `backup-kit-open` writes `backup.kit`'s keys there, and
`set-daily-backups` turns the agent's daily backup round on or off (`backup.on`; off by default, since 2026-12-15).
`restore-create` makes the sandbox `slug` there from its drive backup in `backup.folder`, as itself, and `backup-delete`
deletes the backups that computer keeps of `slug` on its own disk (sent only to an agent advertising it).

(2026-12-31) Several generations are kept, and a copy outside the computer: sent only to an agent advertising
`backup-generations`. `set-outside-backups` (`slug: "*"`) says where that copy goes, `backup.place` (a folder on another
drive or a share, a restic address, "" for nowhere), `backup.synced` where something else carries a folder of the
computer's own disk away; `backup-outside` takes it now. `backup-look` lists the generations of `slug` in `backup.from` or
`backup.folder`, and with a `backup.snapshot` says what that one holds. `restore-files` puts one's files into a new folder
under `backup.to`, `restore-into` writes them over the sandbox `slug` itself, which is stopped for it. `backup-accept` says
that the newest one is right though it is far smaller than the one before, and `backup-check` reads a part back and
restores a sample now rather than in its week. */
export const DEVICE_BACKUP_OP_NAMES = ["backup-to", "backups-in", "backup-kit", "backup-kit-open", "set-daily-backups", "restore-create", "backup-delete"] as const;
export const DEVICE_BACKUP_GENERATION_OP_NAMES = [
    "set-outside-backups",
    "backup-outside",
    "backup-look",
    "restore-files",
    "restore-into",
    "backup-accept",
    "backup-check",
] as const;
export const DEVICE_BACKUP_OPS: ReadonlySet<DeviceSandboxOp> = new Set(DEVICE_BACKUP_OP_NAMES);
export const DEVICE_BACKUP_GENERATION_OPS: ReadonlySet<DeviceSandboxOp> = new Set(DEVICE_BACKUP_GENERATION_OP_NAMES);

const SnapshotSchema = z.string().regex(/^(latest|[0-9a-f]{8,64})$/);
const FolderSchema = z.string().min(1).max(4096);
/** Which of a computer's places a generation is read from: the one its daily backups go to, or the copy outside it. */
export const BackupFromSchema = z.enum(["here", "outside"]);
export type BackupFrom = z.infer<typeof BackupFromSchema>;

// What a backup op carries, each field for the ops that read it and refused by the agent for any other. The folder is
// a path on that computer as it spells it (a drive's mount point, `E:\\`); the passphrase and the kit reach ic on its
// stdin only, never its argv or a log.
export const DeviceSandboxBackupSchema = z.strictObject({
    folder: FolderSchema.optional(),
    snapshot: SnapshotSchema.optional(),
    passphrase: z.string().min(12).max(1024).optional().meta({ secret: true }),
    kit: z.string().min(1).max(1_000_000).optional(),
    on: z.boolean().optional(),
    place: z.string().max(4096).optional(),
    synced: z.boolean().optional(),
    from: BackupFromSchema.optional(),
    to: FolderSchema.optional(),
});
export type DeviceSandboxBackup = z.infer<typeof DeviceSandboxBackupSchema>;

// A sandbox row's `lastBackup`: this side's newest full backup of it, daily or onto a drive (`ic sandbox backup --to`),
// when, into which repository, which snapshot. Null when this side has taken none; absent from an ic without `backup-drive`.
export const DeviceLastBackupSchema = z.object({ at: z.number(), repo: z.string(), snapshot: z.string().nullable().optional() });
export type DeviceLastBackup = z.infer<typeof DeviceLastBackupSchema>;

/* (2026-12-31) WHAT A SIDE KEEPS OF A SANDBOX (`ic sandbox list --json`, a row's `backups`): what its last runs wrote down,
read without opening a repository. Every field is absent until there is one, and read leniently: a newer ic's word for a
doubt or a result must not fail the row. */

/** The doubt that its owner has to look at: a backup without the workspace. */
export const DOUBT_NO_WORKSPACE = "no-workspace";

/** One generation, its id as restic shows it. `doubt` says why it is not a good one: `partial` (files it could not read),
 *  `no-workspace`, `fewer-files`, `smaller`; while the newest is doubted no good one before it is let go. */
export const BackupGenerationSchema = z.object({
    id: z.string(),
    at: z.number(),
    reason: z.string().optional(),
    bytes: z.number().optional(),
    files: z.number().optional(),
    workFiles: z.number().optional(),
    doubt: z.string().optional(),
});
export type BackupGeneration = z.infer<typeof BackupGenerationSchema>;

/** A part of a repository read back, `part` of `parts` (one a week, so all of it over that many): `ok` or `damaged`. */
const BackupCheckedSchema = z.object({ at: z.number(), result: z.string(), part: z.number().optional(), parts: z.number().optional(), said: z.string().optional() });
/** A sample of the newest generation restored beside the sandbox: `ok` or `failed`, and what was looked at. */
const BackupTestedSchema = z.object({
    at: z.number(),
    result: z.string(),
    files: z.number().optional(),
    compared: z.number().optional(),
    database: z.boolean().optional(),
    said: z.string().optional(),
});

export const DeviceBackupsSchema = z.object({
    // Newest first; `readAt` is when they were read.
    generations: z.array(BackupGenerationSchema).optional(),
    readAt: z.number().optional(),
    // How many older ones went for want of disk room, and when last.
    gaveUp: z.object({ at: z.number(), count: z.number() }).optional(),
    check: BackupCheckedSchema.optional(),
    outsideCheck: BackupCheckedSchema.optional(),
    test: BackupTestedSchema.optional(),
    // Why the last look gave way (the computer was busy, a drive was not there).
    waiting: z.object({ at: z.number(), said: z.string() }).optional(),
    // The copy outside the computer: `place` as its owner set it, null where they want none, when the newest one went there
    // and into which repository, and why the last try did not. Absent while nobody has said anything of it.
    outside: z
        .object({
            place: z.string().nullable().optional(),
            at: z.number().optional(),
            repo: z.string().nullable().optional(),
            generations: z.array(BackupGenerationSchema).optional(),
            said: z.string().optional(),
            triedAt: z.number().optional(),
        })
        .optional(),
});
export type DeviceBackups = z.infer<typeof DeviceBackupsSchema>;

/** What one generation holds (`backup-look` with a `snapshot`): the folders at the top of its workspace, at most forty of
 *  `folderCount`; whether its conversations are in it, and what a sandbox is made again from. */
export const BackupHoldsSchema = BackupGenerationSchema.extend({
    folders: z.array(z.string()),
    folderCount: z.number(),
    looseFiles: z.number(),
    conversations: z.boolean(),
    definition: z.boolean(),
    key: z.boolean(),
});
export type BackupHolds = z.infer<typeof BackupHoldsSchema>;

// (2026-12-15) What `ic sandbox backup-delete --json` answers: `none` when that computer's disk held no backup of it.
export const BackupDeletedSchema = z.object({ slug: z.string(), result: z.enum(["deleted", "none"]), bytes: z.number() });
export type BackupDeleted = z.infer<typeof BackupDeletedSchema>;

/* BACKUPS ONTO A DRIVE, AS ic SAYS THEM (2026-12-15; ic's sandbox/backup_drive.blood, backup_kit.blood,
device_move/from_backup.blood). The machine agent passes ic's `--json` lines on as flow lines (devices.ts, the backup ops),
and the daemon reads them with these: the progress and outcome of a backup onto a drive, what a drive holds, the sealed
recovery kit, what opening one wrote, and the steps of a restore that makes the sandbox. Read leniently (`z.object`): a
newer ic's extra field must not fail an older reader. */

// One sandbox's backup going: restic's own reading, every two seconds. Each number is null until restic knows it.
export const DriveBackupProgressSchema = z.object({
    slug: z.string(),
    phase: z.literal("backing-up"),
    percent: z.number().nullable(),
    bytesDone: z.number().nullable(),
    bytesTotal: z.number().nullable(),
});
export type DriveBackupProgress = z.infer<typeof DriveBackupProgressSchema>;

// How one sandbox's backup, or its restore, ended. `skipped` when another ic run held it.
export const DriveBackupResultSchema = z.object({
    slug: z.string(),
    result: z.enum(["done", "failed", "skipped"]),
    snapshot: z.string().optional(),
    repo: z.string().optional(),
    // The new folder `restore-files` put the files into, as that computer spells it.
    folder: z.string().optional(),
    reason: z.string().optional(),
});
export type DriveBackupResult = z.infer<typeof DriveBackupResultSchema>;

// One drive backup a folder holds, as its index says it (no secret in it), and whether the computer that read it holds
// the key that opens it (`keyHere`) and a sandbox of that slug already (`sandboxHere`).
export const DriveBackupFoundSchema = z.object({
    format: z.literal("intentic-backup-index/1"),
    slug: z.string(),
    name: z.string().nullable(),
    platformId: z.string().nullable(),
    sandboxId: z.string().nullable(),
    side: z.string(),
    icVersion: z.string(),
    at: z.number(),
    snapshot: z.string(),
    bytes: z.number().nullable(),
    keyHere: z.boolean(),
    sandboxHere: z.boolean(),
});
export type DriveBackupFound = z.infer<typeof DriveBackupFoundSchema>;

// The recovery kit: every backup and at-rest key of a computer, sealed under a passphrase (ickit/1: Argon2id, then
// AES-256-GCM over the header). Safe to hand a browser to save; useless without the passphrase.
export const RecoveryKitSchema = z.object({
    format: z.literal("ickit/1"),
    kdf: z.object({ alg: z.literal("argon2id"), m: z.number(), t: z.number(), p: z.number(), salt: z.string() }),
    nonce: z.string(),
    sealed: z.string(),
});
export type RecoveryKit = z.infer<typeof RecoveryKitSchema>;

// What opening a kit on a computer did, by sandbox slug (`shared:<name>` for a shared at-rest key): written, already
// there the same, or left because that computer holds a different key for it.
export const RecoveryKitOpenedSchema = z.object({
    imported: z.array(z.string()),
    same: z.array(z.string()),
    conflicts: z.array(z.string()),
});
export type RecoveryKitOpened = z.infer<typeof RecoveryKitOpenedSchema>;

// A step of a restore that makes the sandbox: opening, image, volumes, files, creating.
export const RestoreStepSchema = z.object({ slug: z.string(), phase: z.string() });
export type RestoreStep = z.infer<typeof RestoreStepSchema>;

/** Each JSON line of `output` that `schema` reads, in order; ic's narration and any other line left. Pure. */
export const linesOf = <T>(output: string, schema: z.ZodType<T>): T[] =>
    output.split(/\r?\n/).flatMap((line) => {
        const parsed = lineOf(line, schema);
        return parsed === undefined ? [] : [parsed];
    });

/** One line read by `schema`, or undefined. Pure. */
export const lineOf = <T>(line: string, schema: z.ZodType<T>): T | undefined => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) {
        return undefined;
    }
    return jsonOf(trimmed, schema);
};

/** Text read as JSON and then by `schema`, or undefined: neither step throws. Pure. */
export const jsonOf = <T>(text: string, schema: z.ZodType<T>): T | undefined => schema.safeParse(JSON_TEXT.safeParse(text.trim()).data).data;

// Text read as JSON, failing as a parse rather than a throw: a line that is not JSON is no line of ic's.
const JSON_TEXT = z.string().transform((text, context) => {
    try {
        return JSON.parse(text) as unknown;
    } catch (error) {
        context.addIssue({ code: "custom", message: errorMessage(error) });
        return z.NEVER;
    }
});

/* THE EDITOR'S ROUTES (contracts/sandbox-backups.contract.ts): a computer's Backups section. Every input names the
computer by its host id, as the Devices view does, and a folder as that computer spells it. */

export const SandboxBackupToFolderSchema = z.strictObject({
    hostId: z.string().min(1),
    folder: FolderSchema,
    // Which sandboxes; left out, every one that computer keeps (never a runner, nor one another side of it keeps).
    slugs: z.array(z.string().min(1)).max(200).optional(),
});
export type SandboxBackupToFolder = z.infer<typeof SandboxBackupToFolderSchema>;

export const SandboxBackupFolderSchema = z.strictObject({ hostId: z.string().min(1), folder: FolderSchema });
export type SandboxBackupFolder = z.infer<typeof SandboxBackupFolderSchema>;

export const SandboxBackupsInFolderSchema = z.object({ backups: z.array(DriveBackupFoundSchema) });
export type SandboxBackupsInFolder = z.infer<typeof SandboxBackupsInFolderSchema>;

export const SandboxBackupKitAskSchema = z.strictObject({
    hostId: z.string().min(1),
    passphrase: z.string().min(12).max(1024).meta({ secret: true }),
});
export const SandboxBackupKitSchema = z.object({ fileName: z.string(), content: z.string() });
export type SandboxBackupKit = z.infer<typeof SandboxBackupKitSchema>;

export const SandboxBackupOpenKitSchema = z.strictObject({
    hostId: z.string().min(1),
    content: z.string().min(1).max(1_000_000),
    passphrase: z.string().min(12).max(1024).meta({ secret: true }),
});

export const SandboxBackupRestoreSchema = z.strictObject({
    hostId: z.string().min(1),
    folder: FolderSchema,
    slug: z.string().min(1),
    snapshot: SnapshotSchema.optional(),
});
export type SandboxBackupRestore = z.infer<typeof SandboxBackupRestoreSchema>;

export const SandboxBackupDailySchema = z.strictObject({ hostId: z.string().min(1), on: z.boolean() });
export const SandboxBackupDailyAnswerSchema = z.object({ message: z.string() });

// The backups a computer keeps of a sandbox on its own disk, deleted (`backup-delete`).
export const SandboxBackupDeleteSchema = z.strictObject({ hostId: z.string().min(1), slug: z.string().min(1) });

/* (2026-12-31) The generations a computer keeps, and its copy outside itself. A place is `here`, `outside`, or a `folder`
drive backups are in. */

const placeOf = { hostId: z.string().min(1), slug: z.string().min(1), from: BackupFromSchema.optional(), folder: FolderSchema.optional() };

export const SandboxBackupGenerationsAskSchema = z.strictObject(placeOf);
export type SandboxBackupGenerationsAsk = z.infer<typeof SandboxBackupGenerationsAskSchema>;
export const SandboxBackupGenerationsSchema = z.object({ generations: z.array(BackupGenerationSchema) });
export const SandboxBackupHoldsAskSchema = z.strictObject({ ...placeOf, snapshot: SnapshotSchema });
export type SandboxBackupHoldsAsk = z.infer<typeof SandboxBackupHoldsAskSchema>;

export const SandboxBackupRestoreFilesSchema = z.strictObject({ ...placeOf, snapshot: SnapshotSchema, to: FolderSchema });
export type SandboxBackupRestoreFiles = z.infer<typeof SandboxBackupRestoreFilesSchema>;
export const SandboxBackupRestoreIntoSchema = z.strictObject({ ...placeOf, snapshot: SnapshotSchema });
export type SandboxBackupRestoreInto = z.infer<typeof SandboxBackupRestoreIntoSchema>;

export const SandboxBackupOutsideSchema = z.strictObject({ hostId: z.string().min(1), place: z.string().max(4096), synced: z.boolean().optional() });
export type SandboxBackupOutside = z.infer<typeof SandboxBackupOutsideSchema>;
export const SandboxBackupOutsideAnswerSchema = z.object({ place: z.string().nullable() });
export const SandboxBackupOutsideNowSchema = z.strictObject({ hostId: z.string().min(1), slugs: z.array(z.string().min(1)).max(200).optional() });
export type SandboxBackupOutsideNow = z.infer<typeof SandboxBackupOutsideNowSchema>;

export const SandboxBackupOneSchema = z.strictObject({ hostId: z.string().min(1), slug: z.string().min(1) });
/** How a look ended: `done` when all was well, `damaged`, `postponed` with its reason, `none` with no backup to look at. */
export const BackupCheckedAnswerSchema = z.object({ slug: z.string(), result: z.string(), found: z.array(z.string()).default([]), reason: z.string().optional() });
export type BackupCheckedAnswer = z.infer<typeof BackupCheckedAnswerSchema>;
export const BackupAcceptedSchema = z.object({ slug: z.string(), result: z.string(), snapshot: z.string().optional() });
export type BackupAccepted = z.infer<typeof BackupAcceptedSchema>;

// One line of a backup onto a folder, or a restore, as the editor reads it: a sandbox's progress (a backup's restic
// reading, a restore's step), how it ended, and with several, a last summary. `error` ends a stream that could not go on.
export const SandboxBackupLineSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("progress"),
        slug: z.string(),
        phase: z.string(),
        percent: z.number().nullable().optional(),
        bytesDone: z.number().nullable().optional(),
        bytesTotal: z.number().nullable().optional(),
    }),
    z.object({
        kind: z.literal("sandbox"),
        slug: z.string(),
        result: z.enum(["done", "failed", "skipped"]),
        snapshot: z.string().optional(),
        repo: z.string().optional(),
        folder: z.string().optional(),
        reason: z.string().optional(),
    }),
    z.object({ kind: z.literal("done"), ok: z.number().int().nonnegative(), failed: z.number().int().nonnegative() }),
    z.object({ kind: z.literal("error"), message: z.string() }),
]);
export type SandboxBackupLine = z.infer<typeof SandboxBackupLineSchema>;
