import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import { roleSetupId, type SetupSettings, suggestedSetup, withJobsPlaced } from "@intentic/sandbox-contract/models/model-setups";

// The two jobs filing asks (contract model-roles.ts): the first says where a file goes, the second writes words about folders.
export const FILING_JOB = "file-downloads" satisfies ModelRole;
export const FILING_WORDS_JOB = "folder-lines" satisfies ModelRole;

/**
 * The map with filing's jobs on the setup each is suggested, or undefined where there is nothing to place. A sandbox that
 * placed its jobs before these came has them on none, where a job does not run: the press that asks for filing puts them on
 * the ladder, to be seen and moved on Jobs like any other. One its owner took off comes back by that press alone.
 */
export const withFilingPlaced = (settings: SetupSettings): Record<ModelRole, string> | undefined =>
    settings.roleSetups === undefined || roleSetupId(settings, FILING_JOB) !== undefined
        ? undefined
        : withJobsPlaced(
              settings,
              [],
              [FILING_JOB, FILING_WORDS_JOB].filter((job) => roleSetupId(settings, job) === undefined),
              suggestedSetup,
          );
