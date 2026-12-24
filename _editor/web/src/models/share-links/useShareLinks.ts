import type { ShareLinksList } from "@intentic/sandbox-contract/schemas/share-link";
import { useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { rpcKey } from "../../lib/queryKeys";
import { withPages } from "./olderPages";

// The sandbox's shared links and whether it can make one now, keyed by its procedure: the entry the preview extension's
// Shared links list reads too, so a link made in the Share dialog is in that list without a second read. Read afresh each
// time a reader opens it and when the window is looked at again (stale at once), never on a timer: whether the platform
// answers changes with the network, and nothing pushes that.

/** The links' calls, as a sandbox of any age answers them (olderPages.ts). */
export const shareLinks = withPages(sandboxRpc);

export function useShareLinks() {
    const queryClient = useQueryClient();
    // `rpcKey`'s entry, which the extension's list (`readKey`) reads too.
    const queryKey = rpcKey(`shareLinks.list`);

    const { query, error, loaded } = useSandboxQuery<ShareLinksList>({
        queryKey,
        queryFn: () => shareLinks.list(),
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
        answered: (): Promise<ShareLinksList> => queryClient.ensureQueryData({ queryKey, queryFn: () => shareLinks.list() }),
        invalidate: async (): Promise<void> => {
            await queryClient.invalidateQueries({ queryKey });
        },
    };
}
