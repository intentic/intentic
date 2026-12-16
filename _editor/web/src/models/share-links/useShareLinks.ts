import type { ShareLinksList } from "@intentic/sandbox-contract/schemas/share-link";
import { useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { useSandboxScope } from "../../client/sandbox/scope/useSandboxScope";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";

// The sandbox's shared links and whether it can make one now, keyed by its procedure: the entry the preview extension's
// Shared links list reads too, so a link made in the Share dialog is in that list without a second read. Read afresh each
// time a reader opens it and when the window is looked at again (stale at once), never on a timer: whether the platform
// answers changes with the network, and nothing pushes that.

export function useShareLinks() {
    const queryClient = useQueryClient();
    // The active sandbox's scope keys as `rpcKey` does, so the extension's list (`readKey`) reads this same entry.
    const scope = useSandboxScope();
    const queryKey = scope.key(`shareLinks.list`);

    const { query, error, loaded } = useSandboxQuery<ShareLinksList>({
        queryKey,
        queryFn: () => scope.rpc.shareLinks.list(),
        staleTime: 0,
    });

    return {
        list: computed(() => query.data.value),
        /** Asking still, with nothing to say yet. */
        waiting: computed(() => query.data.value === undefined && error.value === undefined),
        error,
        loaded,
        retry: (): void => void query.refetch(),
        /** The list once the sandbox has answered: at once when it has, else the read under way (or one begun now). */
        answered: (): Promise<ShareLinksList> => queryClient.ensureQueryData({ queryKey, queryFn: () => scope.rpc.shareLinks.list() }),
        invalidate: async (): Promise<void> => {
            await queryClient.invalidateQueries({ queryKey });
        },
    };
}
