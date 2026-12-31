import { procedure } from "../protocol/route-meta.js";
import { streamOf } from "../protocol/routes.js";
import {
    BackupAcceptedSchema,
    BackupCheckedAnswerSchema,
    BackupDeletedSchema,
    BackupHoldsSchema,
    SandboxBackupDailyAnswerSchema,
    SandboxBackupDailySchema,
    SandboxBackupDeleteSchema,
    SandboxBackupFolderSchema,
    SandboxBackupGenerationsAskSchema,
    SandboxBackupGenerationsSchema,
    SandboxBackupHoldsAskSchema,
    SandboxBackupKitAskSchema,
    SandboxBackupKitSchema,
    SandboxBackupLineSchema,
    SandboxBackupOneSchema,
    SandboxBackupOpenKitSchema,
    SandboxBackupOutsideAnswerSchema,
    SandboxBackupOutsideNowSchema,
    SandboxBackupOutsideSchema,
    SandboxBackupRestoreFilesSchema,
    SandboxBackupRestoreIntoSchema,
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
                "Turns the daily backup round on one of your computers on or off (off until you turn it on): once a day it backs each sandbox there up into its saved repository, a stopped one once after it ran, keeping one a day for a week and one a week for a month. As the disk fills up older ones go before a new one is refused.",
        })
        .input(SandboxBackupDailySchema)
        .output(SandboxBackupDailyAnswerSchema),
    deleteHere: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/delete",
            summary: "Delete a sandbox's backups on a computer's own disk",
            description:
                "Deletes the backups one of your computers keeps of a sandbox on its own disk, giving that space back. Its backup key stays, so a backup of it on a drive still opens, and a repository saved elsewhere is left as it is.",
        })
        .input(SandboxBackupDeleteSchema)
        .output(BackupDeletedSchema),
    // (2026-12-31) Several backups of each, looked after, and a copy outside the computer.
    generations: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/generations",
            summary: "The backups one place holds of a sandbox",
            description:
                "Lists the backups of a sandbox in a place on one of your computers: the repository its daily backups go to, its copy outside that computer, or a folder on a drive. Each with its time, its size, how many files it holds and whether it is doubted. Opens the repository with that computer's key; changes nothing.",
        })
        .input(SandboxBackupGenerationsAskSchema)
        .output(SandboxBackupGenerationsSchema),
    holds: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/holds",
            summary: "What one backup of a sandbox holds",
            description:
                "Says what one backup of a sandbox holds before you restore it: the folders at the top of its workspace, whether its conversations are in it, and whether the sandbox can be made again from it.",
        })
        .input(SandboxBackupHoldsAskSchema)
        .output(BackupHoldsSchema),
    restoreFiles: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/restore-files",
            summary: "Put a backup's files into a folder",
            description:
                "Restores one backup of a sandbox into a new folder under one you name on that computer, to look through or copy from. The sandbox itself is left as it is.",
        })
        .input(SandboxBackupRestoreFilesSchema)
        .output(streamOf(SandboxBackupLineSchema)),
    restoreInto: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/restore-into",
            summary: "Bring a sandbox back to one of its backups",
            description:
                "Writes one backup's files over the sandbox it was taken of, which is stopped for it and started again. Files made since that the backup does not hold stay. It runs to its end on that computer whether or not this answer is still read, as when the sandbox being restored is the one you ask through.",
        })
        .input(SandboxBackupRestoreIntoSchema)
        .output(streamOf(SandboxBackupLineSchema)),
    setOutside: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/outside",
            summary: "Say where a computer's copy outside itself goes",
            description:
                "Sets where one of your computers puts a copy of every sandbox it keeps, once a day, besides its daily backups: a folder on another drive or a network share, or a restic address whose credentials that computer has. Empty for nowhere. A folder on the computer's own disk is refused unless something else carries it away.",
        })
        .input(SandboxBackupOutsideSchema)
        .output(SandboxBackupOutsideAnswerSchema),
    copyOutside: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/copy-outside",
            summary: "Take the copy outside a computer now",
            description:
                "Backs sandboxes on one of your computers up into its place outside itself now, one after another, rather than on its next daily round. The answer streams how each one ended, then a summary.",
        })
        .input(SandboxBackupOutsideNowSchema)
        .output(streamOf(SandboxBackupLineSchema)),
    accept: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/accept",
            summary: "Say that a sandbox's newest backup is right",
            description:
                "A backup far smaller than the one before it, or without the workspace, is doubted, and while it is no older one is let go. This says that the newest is right, so the older ones age out again.",
        })
        .input(SandboxBackupOneSchema)
        .output(BackupAcceptedSchema),
    check: systemRoute
        .route({
            method: "POST",
            path: "/system/sandbox-backups/check",
            summary: "Check a sandbox's backups now",
            description:
                "Reads a part of a sandbox's backups back and restores a sample of the newest into a scratch place that is removed again, now rather than in its week. It gives way when that computer is busy or a backup needs the repository.",
        })
        .input(SandboxBackupOneSchema)
        .output(BackupCheckedAnswerSchema),
};
