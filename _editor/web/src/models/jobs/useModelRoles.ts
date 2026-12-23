import type { ModelRoleEntry, WornRole } from "@intentic/sandbox-contract/models/model-roles";
import { computed, type ComputedRef } from "vue";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { sharedRead } from "../../lib/queries/sharedRead";
import { rolesBeforeContributions } from "./modelRoles";

export interface ModelRolesState {
    /** Every job, switched-off extensions' included, in the page's order; undefined until the list is read. */
    readonly roles: ComputedRef<readonly ModelRoleEntry[] | undefined>;
    /**
     * The roles this reader may see, each placed on a setup as a job is. Undefined until the list is read.
     * compat(daemon<1.469.0): and for good, since its role cards hold their own lists of models: `roles` read and this not.
     */
    readonly worn: ComputedRef<readonly WornRole[] | undefined>;
}

/**
 * The jobs a model setup can be chosen for: what the sandbox serves, or, from a daemon older than that route, the table
 * it held (modelRoles.ts). One read between everyone who draws a job's name, which on the board is every card.
 */
export const useModelRoles = sharedRead((): ModelRolesState => {
    const served = computed(() => supportsRoute(`settings.modelRoles`));
    const { query } = useSandboxQuery({ ...rpcQuery(`settings.modelRoles`), enabled: served });
    return {
        roles: computed(() => (served.value ? query.data.value?.roles : rolesBeforeContributions())),
        worn: computed(() => (served.value ? query.data.value?.worn : undefined)),
    };
});
