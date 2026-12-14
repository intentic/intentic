import type { ModelSource } from "@intentic/sandbox-contract/models/model-pins";
import type { ModelRoleEntry } from "@intentic/sandbox-contract/models/model-roles";
import type { ComputedRef, InjectionKey } from "vue";
import { useModelRoles } from "../../../../models/jobs/useModelRoles";
import { readConnectedCatalogs, roleSources } from "../../../../models/providers/roleModel";
import { type SandboxSettingsSeam, useSandboxSettings } from "../../../../models/sandbox/useSandboxSettings";

// What placing a job reads and writes outside the Jobs page (AgentRunJobs.vue): the settings it writes `roleSetups`
// into, the served jobs, and the connected models the presets are worked out from. A seam injected with these
// composables as its default, so a suite hands it fakes through provide.
export interface JobPlacementSeam extends SandboxSettingsSeam {
    readonly roles: ComputedRef<readonly ModelRoleEntry[] | undefined>;
    readonly sources: ComputedRef<readonly ModelSource[]>;
    /** Reads the connected catalogs a preset's models are worked out from, once something asks. */
    readonly readCatalogs: () => void;
}

export const JOB_PLACEMENT_KEY: InjectionKey<JobPlacementSeam> = Symbol(`jobPlacement`);

export const useJobPlacement = (): JobPlacementSeam => {
    const { settings, patch, refusal } = useSandboxSettings();
    const { roles } = useModelRoles();
    return { settings, patch, refusal, roles, sources: roleSources, readCatalogs: readConnectedCatalogs };
};
