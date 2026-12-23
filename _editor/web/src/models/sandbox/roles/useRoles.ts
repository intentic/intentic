import type { RolesList, RoleWrite } from "@intentic/sandbox-contract/schemas/roles";
import type { Saved } from "@intentic/sandbox-contract/schemas/revisions";
import { mapLoaded } from "@intentic/extension-api";
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { rpcQuery } from "../../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { rpcKey } from "../../../lib/queryKeys";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";

// Named roles (`.intentic/config/roles.json`) via the daemon's roles routes; saving or removing is a
// plain mutation plus refetch, no apply or stream. `connected` lists which named accounts this sandbox is actually
// signed into, separate from the roles.

export function useRoles() {
    const queryClient = useQueryClient();
    const { query, loaded } = useSandboxQuery(rpcQuery(`roles.list`));

    // This list and the jobs list, which holds each role too; capabilities, environment and panels are unaffected.
    const invalidate = async (): Promise<void> => {
        await Promise.all([rpcKey(`roles.list`), rpcKey(`settings.modelRoles`)].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    };

    // Upsert by id: saving an existing id edits that role. One naming the revision it was read at is refused, carrying
    // the role as it now stands, when the role moved since (schemas/revisions.ts); it answers the revision it wrote.
    const save = useMutation({
        mutationFn: (role: RoleWrite): Promise<Saved> => sandboxRpc.roles.save(role),
        onSuccess: invalidate,
    });
    const remove = useMutation({
        mutationFn: (id: string) => sandboxRpc.roles.remove({ id }),
        onSuccess: invalidate,
    });

    // Each at the revision it was listed at, which a save made from it names.
    const roles = computed<RolesList[`roles`]>(() => query.data.value?.roles ?? []);
    const connected = computed<string[]>(() => query.data.value?.connected ?? []);
    return {
        roles,
        connected,
        // Checked per account id, not per role: a role naming three accounts needs only one connected.
        isConnected: (capabilityId: string): boolean => connected.value.includes(capabilityId),
        loaded: computed(() => mapLoaded(loaded.value, (answer) => answer.roles)),
        save,
        remove,
    };
}
