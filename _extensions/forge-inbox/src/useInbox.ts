import type { AgentLaunchCard, ViewBadge } from "@intentic/extension-api";
import { sandboxPoll } from "@intentic/extension-api";
import type { AgentRunBooking, AgentRunChoice } from "@intentic/extension-ui";
import { runPickOf } from "@intentic/sandbox-contract/schemas/agent";
import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter, toValue } from "vue";
import { host } from "./host";
import { t } from "./i18n.js";
import { attentionOf } from "./owed";
import { post } from "./presses";
import { unwatched } from "./scanners";
import { titleOf } from "./sections";
import { type Detail, type FixRequest, type FixResponse, type Item, refOf, routes, type Snapshot } from "./wire";

/* THE VIEW'S DATA: the backend's snapshot (src/server: the last round of reading the forges joined with the agents on
   each item), an item read whole when its row opens, and the agent press. The badge reads the same snapshot on its own
   poll from activation, so the tile is live while the view is closed, and a press refreshes both. The writes on the forge
   are the window's runs (presses.ts), which re-read through `settle`. */

// The backend reads the forges every five minutes and within a minute of a hook; a minute here is only how soon an
// agent's change of stance shows.
const POLL_MS = 60_000;

export const snapshotQuery = () => ({
    queryKey: host().sandbox.key(`forge-inbox`, `snapshot`),
    queryFn: (): Promise<Snapshot> => host().backend.json<Snapshot>(routes.snapshot),
});

// The board as the last read found it, on its own poll from activation: the tile's badge and the Inbox's rows read it
// while the view is closed. Read fresh each time, so a press's refresh shows the agent it started.
const { state: polled, start: startPoll, refresh: refreshPoll } = sandboxPoll<Snapshot | undefined>({
    host,
    everyMs: POLL_MS,
    initial: () => undefined,
    read: (api) => api.sandbox.fetch({ ...snapshotQuery(), staleTime: 0 }),
});
export { polled, refreshPoll, startPoll };

// The badge: what the items owe the reader (owed.ts), and the one question about repositories nobody scans; never cleared
// by looking.
export const badge = (): ViewBadge | undefined => {
    const attention = attentionOf(polled.value?.items ?? []);
    const owed = attention.owed + (unwatched(polled.value?.repos ?? []).length > 0 ? 1 : 0);
    if (owed === 0) {
        return undefined;
    }
    const tooltip = [t(`badge.owed`, { count: owed }, owed), attention.handled === 0 ? undefined : t(`badge.handled`, { count: attention.handled })]
        .filter((part) => part !== undefined)
        .join(` · `);
    return { count: owed, tooltip, tone: attention.tone };
};

// The card the agents board draws while an agent is started on `item`, from its press until the agent's own card arrives.
export const fixCardOf = (item: Item): AgentLaunchCard => {
    const words = { ref: item.alerts === undefined ? refOf(item) : titleOf(item), title: item.title };
    return item.kind === `pull` ? { title: t(`launch.review`, words), note: t(`launch.reviewing`) } : { title: t(`launch.fix`, words), note: t(`launch.fixing`) };
};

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

/** One file a pull request changes, before and after, as the app's viewer asks for it. */
export const readFile = (item: Item, path: string): Promise<FileDiff> => host().backend.json<FileDiff>(routes.file(item.id, path));

export function useInbox() {
    const api = host();
    const queryClient = useQueryClient();
    const spec = snapshotQuery();
    // allow(product-polling): the snapshot joins the agents roster at read time and nothing tells this view the roster or the
    // backend's state moved (its state dir is outside the file watcher); paused while the tab is hidden, a press refreshes at once.
    const { data, error, isPending } = useQuery({ ...spec, enabled: computed(() => api.sandbox.reachable()), refetchInterval: POLL_MS });
    const settle = async (): Promise<void> => {
        await queryClient.invalidateQueries({ queryKey: spec.queryKey });
        refreshPoll();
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
        // The snapshot's and the badge's re-read, for a write that outlives the view: the cache it refreshes does too.
        settle,
    };
}
