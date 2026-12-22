import { type MaybeRefOrGetter, computed, toValue } from "vue";
import { sandboxRaw } from "../../client/sandbox/sandboxRaw";
import { useSandboxQuery } from "../../client/sandbox/useSandboxQuery";
import { INBOUND_LINKS } from "../../lib/queryKeys";
import { queryClient } from "../../lib/queryPersistence";

// compat(daemon<1.437.0): the whole file; no sandbox holds a link then.
// The other sandboxes' links into this one (GET /system/links), as one shared cache entry: Sandbox ▸ Map draws them, the
// Messages page lists them under Older sandboxes, and its tab counts the tasks on them that wait for the owner's yes.
// Whatever mints, re-terms or revokes one, or answers a task on it, marks this stale (`inboundLinksChanged`).

/** The links, read only for a reader the daemon answers them to (maintainer and up). */
export const useInboundLinks = (enabled: MaybeRefOrGetter<boolean>) =>
    useSandboxQuery({
        queryKey: INBOUND_LINKS.of(),
        queryFn: async () => (await sandboxRaw(`GET /system/links`)).links,
        enabled: computed(() => toValue(enabled)),
    });

/** How many tasks wait on every link together: what the owner has to answer before any of them starts. */
export const useWaitingLinkTasks = (enabled: MaybeRefOrGetter<boolean>) => {
    const { query } = useInboundLinks(enabled);
    return computed(() => (query.data.value ?? []).reduce((sum, link) => sum + link.requests.length, 0));
};

/** After a link was minted, revoked, re-termed or a task on it answered: read again by whoever draws them. */
export const inboundLinksChanged = (): Promise<void> => queryClient.invalidateQueries({ queryKey: INBOUND_LINKS.of() });
