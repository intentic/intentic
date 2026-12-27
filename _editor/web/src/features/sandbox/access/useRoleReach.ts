import { accessFence } from "@intentic/sandbox-contract/policy/fence-paths";
import { fenceHoldsRole } from "@intentic/sandbox-contract/policy/role-home";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { useRoles } from "../../../models/sandbox/roles/useRoles";
import type { AccessAnswers } from "./answers/accessAnswers";

// Which assistants an access's folders hand over: the same derivation the daemon refuses on (roles/role-reach.ts). An
// assistant lives where it starts, and the folders either cover that place or they do not. Read by the picker that
// chooses the folders and by the rows that report them, so what the screen promises is what the daemon will accept.

export function useRoleReach() {
    const { roles } = useRoles();
    const reach = (folders: readonly string[] | undefined): Role[] => roles.value.filter((card) => fenceHoldsRole(accessFence(folders), card));
    return {
        reach,
        /**
         * How many assistants a chat over these answers talks to. Unknown where a folder is an older sandbox's area
         * (compat(daemon<1.481.0)): only that sandbox knows what is in it.
         */
        talksTo: ({ areas, assistants }: AccessAnswers): number | undefined =>
            areas?.some((entry) => !entry.endsWith(`/`)) === true
                ? undefined
                : reach(areas).filter((role) => assistants?.includes(role.id) !== false).length,
    };
}
