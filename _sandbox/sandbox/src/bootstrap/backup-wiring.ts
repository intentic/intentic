import { forgeAccounts } from "../capabilities/cli/git-access.js";
import { pullRequestFor } from "../forge/pull-requests.js";
import type { BackupWiring } from "../git/remote/backup/backup-status.js";
import type { BootPhase } from "./boot-phase.js";

// What the backup engine (git/remote/backup/) is handed from above the git layer for the pull-request destination: the
// owner's connected GitHub and GitLab accounts to open a review branch's pull request with (forge/pull-requests.ts), and
// the settings write a hands-off sandbox switches the destination by.

export type BackupDestinationWiring = Required<Pick<BackupWiring, "pullRequests" | "setDestination">>;

export const backupDestinationWiring = (services: BootPhase["services"], logger: BootPhase["logger"]): BackupDestinationWiring => ({
    pullRequests: (ask) =>
        pullRequestFor({ accounts: () => forgeAccounts(services.capabilities), warn: (fields, message) => logger.warn(fields, message) }, ask),
    setDestination: async (destination) => {
        await services.sandboxSettings.patch(() => ({ backupDestination: destination }));
    },
});
