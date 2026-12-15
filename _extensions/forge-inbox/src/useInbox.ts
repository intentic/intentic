import type { ViewBadge } from "@intentic/extension-api";
import { sandboxPoll } from "@intentic/extension-api";
import type { AgentRunBooking, AgentRunChoice } from "@intentic/extension-ui";
import { runPickOf } from "@intentic/sandbox-contract/schemas/agent";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { host } from "./host";
import { t } from "./i18n.js";
import { attentionOf } from "./owed";
import { type Detail, type FixRequest, type FixResponse, type Item, type ItemAction, routes, type Snapshot, type WriteRequest } from "./wire";

/* THE VIEW'S DATA: the backend's snapshot (src/server: the last round of reading the forges joined with the agents on
   each item), an item read whole when its row opens, and the presses. The badge reads the same snapshot on its own poll
   from activation, so the tile is live while the view is closed, and a press refreshes both. */

// The backend reads the forges every five minutes and within a minute of a hook; a minute here is only how soon an
// agent's change of stance shows.
const POLL_MS = 60_000;

export const snapshotQuery = () => ({
    queryKey: host().sandbox.key(`forge-inbox`, `snapshot`),
    queryFn: (): Promise<Snapshot> => host().backend.json<Snapshot>(routes.snapshot),
});

const post = <T>(path: string, body: FixRequest | WriteRequest | undefined): Promise<T> =>
    host().backend.json<T>(path, { method: `POST`, headers: { "content-type": `application/json` }, body: JSON.stringify(body ?? {}) });

// The badge: what the items owe the reader (owed.ts), never cleared by looking.
const { state: badge, start: startBadge, refresh: refreshBadge } = sandboxPoll<ViewBadge | undefined>({
    host,
    everyMs: POLL_MS,
    initial: () => undefined,
    read: async (api) => {
        const attention = attentionOf((await api.sandbox.fetch(snapshotQuery())).items);
        if (attention.owed === 0) {
            return undefined;
        }
        const tooltip = [t(`badge.owed`, { count: attention.owed }, attention.owed), attention.handled === 0 ? undefined : t(`badge.handled`, { count: attention.handled })]
            .filter((part) => part !== undefined)
            .join(` · `);
        return { count: attention.owed, tooltip, tone: attention.tone };
    },
});
export { badge, startBadge };

/** What a press of the agent button asks: the caret's pick (or the standing model, for a booked run), its verb, its booking. */
export const fixRequestOf = (pick: AgentRunChoice | undefined, standing: AgentRunChoice, mode: FixResume | undefined, booking: AgentRunBooking | undefined): FixRequest => {
    const named = pick ?? (booking !== undefined && standing.model !== `` ? standing : undefined);
    return {
        pick: named === undefined ? undefined : runPickOf(named),
        mode,
        sendAt: booking?.sendAt,
        sendAtReopen: booking?.sendAtReopen,
    };
};

export interface FixPress {
    readonly item: Item;
    readonly request: FixRequest;
}

export interface WritePress {
    readonly item: Item;
    readonly verb: Exclude<ItemAction, `fix`>;
    readonly request: WriteRequest;
}

/** An item read whole, once its row is open; kept while the item has not moved since. */
export const useDetail = (item: MaybeRefOrGetter<Item>, open: MaybeRefOrGetter<boolean>) => {
    const api = host();
    return useQuery({
        queryKey: computed(() => api.sandbox.key(`forge-inbox`, `detail`, toValue(item).id, String(toValue(item).updatedAt))),
        queryFn: (): Promise<Detail> => api.backend.json<Detail>(routes.detail(toValue(item).id)),
        enabled: computed(() => toValue(open) && api.sandbox.reachable()),
        staleTime: POLL_MS,
    });
};

export function useInbox() {
    const api = host();
    const queryClient = useQueryClient();
    const spec = snapshotQuery();
    // allow(product-polling): the snapshot joins the agents roster at read time and nothing tells this view the roster or the
    // backend's state moved (its state dir is outside the file watcher); paused while the tab is hidden, a press refreshes at once.
    const { data, error, isPending } = useQuery({ ...spec, enabled: computed(() => api.sandbox.reachable()), refetchInterval: POLL_MS });
    const settle = async (): Promise<void> => {
        await queryClient.invalidateQueries({ queryKey: spec.queryKey });
        refreshBadge();
    };

    return {
        snapshot: computed(() => data.value),
        error: computed(() => error.value?.message),
        isPending,
        refresh: useMutation({
            mutationFn: () => post<Snapshot>(routes.refresh, undefined),
            onSuccess: (snapshot) => queryClient.setQueryData(spec.queryKey, snapshot),
            onSettled: settle,
        }),
        fix: useMutation({ mutationFn: ({ item, request }: FixPress) => post<FixResponse>(routes.item(item.id, `fix`), request), onSettled: settle }),
        write: useMutation({ mutationFn: ({ item, verb, request }: WritePress) => post<{ readonly ok: true }>(routes.item(item.id, verb), request), onSettled: settle }),
    };
}
