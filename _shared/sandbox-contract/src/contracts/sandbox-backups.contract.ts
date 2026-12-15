import { procedure } from "../protocol/route-meta.js";
import { streamOf } from "../protocol/routes.js";
import {
    BackupDeletedSchema,
    SandboxBackupDailyAnswerSchema,
    SandboxBackupDailySchema,
    SandboxBackupDeleteSchema,
    SandboxBackupFolderSchema,
    SandboxBackupKitAskSchema,
    SandboxBackupKitSchema,
    SandboxBackupLineSchema,
    SandboxBackupOpenKitSchema,
    SandboxBackupRestoreSchema,
    SandboxBackupsInFolderSchema,
    SandboxBackupToFolderSchema,
    RecoveryKitOpenedSchema,
} from "../schemas/device-backups.js";

// (2026-12-15) A COMPUTER'S BACKUPS FROM THE EDITOR (schemas/device-backups.ts): its sandboxes backed up onto a drive,
// the recovery kit that holds their keys, a restore of them onto a fresh computer as themselves, and its daily backup
// round's switch. Each is one op on that computer's agent (schemas/devices.ts, the backup ops); the person's own press is
// the consent, as for a move, and a maintainer is the floor.

// The box itself, as every system route: no control token reaches these whatever the floor.
const systemRoute = procedure.meta({ control: "never" });

export const sandboxBackupsContract = {
    toFolder: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/to-folder",
            summary: "Back a computer's sandboxes up onto a drive",
            description:
                "Backs sandboxes on one of your computers up into a folder there (a USB drive, a network share), one after another: each one's workspace and history, its at-rest key and everything needed to make it again, encrypted with its backup key. Where its daily backups go stays as it is. The answer streams each sandbox's progress and how it ended, then a summary; one that fails does not stop the rest.",
        })
        .input(SandboxBackupToFolderSchema)
        .output(streamOf(SandboxBackupLineSchema)),
    inFolder: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/in-folder",
            summary: "The sandbox backups a folder holds",
            description:
                "Lists the drive backups a folder on one of your computers holds: whose each is, when it was taken, and whether that computer holds the key that opens it and already has a sandbox of that name. Reads no key.",
        })
        .input(SandboxBackupFolderSchema)
        .output(SandboxBackupsInFolderSchema),
    kit: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/kit",
            summary: "Make a computer's recovery kit",
            description:
                "Seals every backup key and at-rest key one of your computers holds into one file under a passphrase you choose, for you to save away from that computer. Without it, a backup taken there cannot be opened once that computer's disk is gone. The passphrase reaches the computer's ic on its standard input only.",
        })
        .input(SandboxBackupKitAskSchema)
        .output(SandboxBackupKitSchema),
    openKit: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/open-kit",
            summary: "Open a recovery kit on a computer",
            description:
                "Writes the keys a recovery kit holds onto one of your computers, so the backups they open restore there. A different key already there for a sandbox is left as it is and named.",
        })
        .input(SandboxBackupOpenKitSchema)
        .output(RecoveryKitOpenedSchema),
    restore: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/restore",
            summary: "Bring a sandbox back from its drive backup",
            description:
                "Makes a sandbox on one of your computers from its backup in a folder there, as itself: its identity, address, connections and files, with nothing set up first. Refused while that sandbox runs anywhere else, so two copies never answer as one. The answer streams its steps and ends in its outcome; a failure takes away what it made.",
        })
        .input(SandboxBackupRestoreSchema)
        .output(streamOf(SandboxBackupLineSchema)),
    daily: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/daily",
            summary: "Turn a computer's daily backups on or off",
            description:
                "Turns the daily backup round on one of your computers on or off (off until you turn it on): once a day it backs each sandbox there up into its saved repository, a stopped one once after it ran, keeping one backup of each, the newest.",
        })
        .input(SandboxBackupDailySchema)
        .output(SandboxBackupDailyAnswerSchema),
    deleteHere: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/delete",
            summary: "Delete a sandbox's backup on a computer's own disk",
            description:
                "Deletes the one backup one of your computers keeps of a sandbox on its own disk, giving that space back. Its backup key stays, so a backup of it on a drive still opens, and a repository saved elsewhere is left as it is.",
        })
        .input(SandboxBackupDeleteSchema)
        .output(BackupDeletedSchema),
};
