import { procedure } from "../protocol/route-meta.js";
import { BackupAllowSchema, BackupNowSchema, BackupStatusSchema } from "../schemas/git/backup.js";
import { OkSchema } from "../schemas/shared.js";

// The git routes about whether the work is backed up (schemas/git/backup.ts), spread into `gitContract` under its own
// keys (`git.backup`, `git.backupNow`, `git.backupAllow`); a file of their own so the git contract stays readable.
export const gitBackupContract = {
    // Whether the work is backed up (schemas/git/backup.ts), per repository of the main tree, and a person's two presses,
    // "back up now" and "that is not a secret"; the agent (the `backup` CLI) reaches the last only by a person's yes on its card.
    backup: procedure
        .route({
            method: "GET",
            path: "/git/backup",
            summary: "Whether the work is backed up",
            description:
                "Per repository of the main tree: whether everything saved here is on its remote, waiting a moment to go, going now, or stopped by a problem, and that problem in the person's terms (the remote moved, a clash, the repository's own check, an account to reconnect, a protected branch, a file too large, something that looks like a secret) with the words of whoever refused. Also whether this sandbox backs up by itself.",
        })
        .meta({ agent: true })
        .output(BackupStatusSchema),
    backupNow: procedure
        .route({
            method: "POST",
            path: "/git/backup",
            summary: "Save and back up now",
            description:
                "Saves whatever is unsaved in the main tree as a version (as a hands-off sandbox does by itself) and starts backing up every repository, or the one named, without waiting for the quiet moment it would wait for. Answers at once with the status as it then stands; read `backup` again for the verdict. A repository with nowhere to back up to, or held by the secret check, stays as it is.",
        })
        .meta({ agent: true })
        .input(BackupNowSchema)
        .output(BackupStatusSchema),
    backupAllow: procedure
        .meta({ agent: "card" })
        .route({
            method: "POST",
            path: "/git/{repo}/backup/allow",
            summary: "Back up what the secret check held",
            description:
                "The person says what the secret check found is not a secret: everything up to the named commit may be sent, and the push starts. Anything a later commit brings is checked again.",
        })
        .input(BackupAllowSchema)
        .output(OkSchema),
};
