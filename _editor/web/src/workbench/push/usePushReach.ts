import type { PushConfig, PushReach } from "@intentic/sandbox-contract/schemas/push";
import { useMutation } from "@tanstack/vue-query";
import { computed, type ComputedRef } from "vue";
import { useAccess } from "../../client/sandbox/access/useAccess";
import { rpcQuery } from "../../client/sandbox/rpcQuery";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { readFailure, supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { optimisticUpdate, restoreFields } from "../../lib/optimistic";
import { queryClient } from "../../lib/queryPersistence";
import { rpcKey } from "../../lib/queryKeys";

// How much this sandbox rings the reader's devices for while they are away (the daemon's push/pace). The reader's, not
// this device's, so it is read and set the same from a window that takes no push of its own: the desktop app, the page
// inside the phone app.

export interface PushReachChoice {
    /** Undefined until read, and for good on a sandbox older than the choice. */
    readonly reach: ComputedRef<PushReach | undefined>;
    readonly choose: (reach: PushReach) => void;
    readonly error: ComputedRef<string | undefined>;
}

export const usePushReach = (): PushReachChoice => {
    const { can } = useAccess();
    const asked = rpcQuery(`push.config`, {});
    const { query } = useSandboxQuery({ ...asked, enabled: computed(() => supportsRoute(`push.reach`) && can(`push.reach`)) });
    const save = useMutation(
        {
            mutationFn: (reach: PushReach) =>
                optimisticUpdate(rpcKey(`push.config`, {}), (held: PushConfig) => ({ ...held, reach }), () => sandboxRpc.push.reach({ reach }), {
                    undo: restoreFields<PushConfig>([`reach`]),
                }),
        },
        queryClient,
    );
    return {
        reach: computed(() => query.data.value?.reach),
        choose: (reach) => save.mutate(reach),
        error: computed(() => (save.error.value === null ? undefined : readFailure(save.error.value))),
    };
};
