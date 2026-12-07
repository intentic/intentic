import type { PublicList } from "@intentic/sandbox-contract/schemas/public";
import { useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { rpcKey } from "../../../lib/queryKeys";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../../client/sandbox/useSandboxQuery";

// Reads the workspace outbox from the app, since Preview's own target needs its own read. Keyed by its procedure, the
// entry the preview extension's outbox view shares, which its manifest's `public` file push reaches through
// PUSHED_READS. Nothing else re-reads it: the `live` tick it once offered (every 1.5 s while a build was in flight) had
// no caller left (2026-12-07).

export function usePublicOutbox() {
    const queryClient = useQueryClient();
    const queryKey = rpcKey(`public.list`);

    const { query, error, loaded } = useSandboxQuery<PublicList>({
        queryKey,
        queryFn: () => sandboxRpc.public.list(),
    });

    return {
        files: computed(() => query.data.value?.files ?? []),
        // The outbox's address; absent on a sandbox with no tunnel, the honest signal that nothing here can publish.
        url: computed(() => query.data.value?.url),
        // Where the list stands; only an answer says the outbox is empty.
        loaded,
        error,
        invalidate: async (): Promise<void> => {
            await queryClient.invalidateQueries({ queryKey });
        },
    };
}
