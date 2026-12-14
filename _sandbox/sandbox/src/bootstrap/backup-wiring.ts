import { forgeAccounts } from "../capabilities/cli/git-access.js";
import { pullRequestFor } from "../forge/pull-requests.js";
import type { BackupWiring } from "../git/remote/backup/backup-status.js";
import { versionedSettingsWrite } from "../seams/config-commits/settings-versions.js";
import { settingsDocument } from "../settings/settings-store.js";
import type { BootPhase } from "./boot-phase.js";

// What the backup engine (git/remote/backup/) is handed from above the git layer for the pull-request destination: the
// owner's connected GitHub and GitLab accounts to open a review branch's pull request with (forge/pull-requests.ts), and
// the settings write a hands-off sandbox switches the destination by, committed as a page's own write
// (settings-versions.ts) so the main tree is never left with settings.json edited and a land refused for it.

export type BackupDestinationWiring = Required<Pick<BackupWiring, "pullRequests" | "setDestination">>;

export const backupDestinationWiring = (services: BootPhase["services"], logger: BootPhase["logger"]): BackupDestinationWiring => ({
    pullRequests: (ask) =>
        pullRequestFor({ accounts: () => forgeAccounts(services.capabilities), warn: (fields, message) => logger.warn(fields, message) }, ask),
    setDestination: (destination) =>
        versionedSettingsWrite(
            services,
            [settingsDocument.path],
            destination === "pull-request" ? "Settings: backups go as a pull request" : "Settings: backups go onto the branch",
            async () => services.sandboxSettings.set({ ...(await services.sandboxSettings.get()), backupDestination: destination }),
        ),
});
