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
deletes the one backup that computer keeps of `slug` on its own disk (sent only to an agent advertising it). */
export const DEVICE_BACKUP_OP_NAMES = ["backup-to", "backups-in", "backup-kit", "backup-kit-open", "set-daily-backups", "restore-create", "backup-delete"] as const;
export const DEVICE_MACHINE_BACKUP_OPS: ReadonlySet<DeviceSandboxOp> = new Set(["backups-in", "backup-kit", "backup-kit-open", "set-daily-backups"]);
export const DEVICE_BACKUP_OPS: ReadonlySet<DeviceSandboxOp> = new Set(DEVICE_BACKUP_OP_NAMES);

// What a backup op carries, each field for the ops that read it and refused by the agent for any other. The folder is
// a path on that computer as it spells it (a drive's mount point, `E:\\`); the passphrase and the kit reach ic on its
// stdin only, never its argv or a log.
export const DeviceSandboxBackupSchema = z.strictObject({
    folder: z.string().min(1).max(4096).optional(),
    snapshot: z
        .string()
        .regex(/^(latest|[0-9a-f]{8,64})$/)
        .optional(),
    passphrase: z.string().min(12).max(1024).optional().meta({ secret: true }),
    kit: z.string().min(1).max(1_000_000).optional(),
    on: z.boolean().optional(),
});
export type DeviceSandboxBackup = z.infer<typeof DeviceSandboxBackupSchema>;

// A sandbox row's `lastBackup`: this side's newest full backup of it, daily or onto a drive (`ic sandbox backup --to`),
// when, into which repository, which snapshot. Null when this side has taken none; absent from an ic without `backup-drive`.
export const DeviceLastBackupSchema = z.object({ at: z.number(), repo: z.string(), snapshot: z.string().nullable().optional() });

// (2026-12-15) What `ic sandbox backup-delete --json` answers: `none` when that computer's disk held no backup of it.
export const BackupDeletedSchema = z.object({ slug: z.string(), result: z.enum(["deleted", "none"]), bytes: z.number() });
export type BackupDeleted = z.infer<typeof BackupDeletedSchema>;

/* BACKUPS ONTO A DRIVE, AS ic SAYS THEM (2026-12-15; ic's sandbox/backup_drive.rs, backup_kit.rs,
device_move/from_backup.rs). The machine agent passes ic's `--json` lines on as flow lines (devices.ts, the backup ops),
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
    folder: z.string().min(1).max(4096),
    // Which sandboxes; left out, every one that computer keeps (never a runner, nor one another side of it keeps).
    slugs: z.array(z.string().min(1)).max(200).optional(),
});
export type SandboxBackupToFolder = z.infer<typeof SandboxBackupToFolderSchema>;

export const SandboxBackupFolderSchema = z.strictObject({ hostId: z.string().min(1), folder: z.string().min(1).max(4096) });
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
    folder: z.string().min(1).max(4096),
    slug: z.string().min(1),
    snapshot: z
        .string()
        .regex(/^(latest|[0-9a-f]{8,64})$/)
        .optional(),
});
export type SandboxBackupRestore = z.infer<typeof SandboxBackupRestoreSchema>;

export const SandboxBackupDailySchema = z.strictObject({ hostId: z.string().min(1), on: z.boolean() });
export const SandboxBackupDailyAnswerSchema = z.object({ message: z.string() });

// The one backup a computer keeps of a sandbox on its own disk, deleted (`backup-delete`).
export const SandboxBackupDeleteSchema = z.strictObject({ hostId: z.string().min(1), slug: z.string().min(1) });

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
        reason: z.string().optional(),
    }),
    z.object({ kind: z.literal("done"), ok: z.number().int().nonnegative(), failed: z.number().int().nonnegative() }),
    z.object({ kind: z.literal("error"), message: z.string() }),
]);
export type SandboxBackupLine = z.infer<typeof SandboxBackupLineSchema>;
