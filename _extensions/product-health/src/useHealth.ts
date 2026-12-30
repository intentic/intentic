import type { AgentLaunchCard, ViewBadge } from "@intentic/extension-api";
import { sandboxPoll } from "@intentic/extension-api";
import type { AgentRunBooking, AgentRunChoice } from "@intentic/extension-ui";
import { runPickOf } from "@intentic/sandbox-contract/schemas/agent";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { host } from "./host";
import { t } from "./i18n.js";
import { attentionOf } from "./owed";
import { titleOf } from "./sections";
import { type Finding, type FixRequest, type FixResponse, routes, type Snapshot } from "./wire";

/* THE VIEW'S DATA: the backend's snapshot (src/server, the last round of reading PostHog joined with the agents on it),
   and the presses. The badge reads the same snapshot on its own poll from activation, so the tile is live while the
   view is closed, and a press refreshes both. */

// The backend reads PostHog every ten minutes; a minute here is only how soon an agent's change of stance shows.
const POLL_MS = 60_000;

export const snapshotQuery = () => ({
    queryKey: host().sandbox.key(`product-health`, `snapshot`),
    queryFn: (): Promise<Snapshot> => host().backend.json<Snapshot>(routes.snapshot),
});

/** A POST to the extension's own backend, as every press makes it. */
export const post = <T>(path: string, body: FixRequest | { readonly origin: string } | undefined): Promise<T> =>
    host().backend.json<T>(path, { method: `POST`, headers: { "content-type": `application/json` }, body: JSON.stringify(body ?? {}) });

// The findings as the last read found them, on their own poll from activation: the tile's badge and the Inbox's rows read
// them while the view is closed. Read fresh each time, so a press's refresh shows the agent it started.
const { state: polled, start: startPoll, refresh: refreshPoll } = sandboxPoll<readonly Finding[] | undefined>({
    host,
    everyMs: POLL_MS,
    initial: () => undefined,
    read: async (api) => (await api.sandbox.fetch({ ...snapshotQuery(), staleTime: 0 })).findings,
});
export { polled, refreshPoll, startPoll };

// The badge: what the findings owe the reader (owed.ts), never cleared by looking.
export const badge = (): ViewBadge | undefined => {
    const attention = attentionOf(polled.value ?? [], Date.now());
    if (attention.owed === 0) {
        return undefined;
    }
    const tooltip = [t(`badge.owed`, { count: attention.owed }, attention.owed), attention.handled === 0 ? undefined : t(`badge.handled`, { count: attention.handled })]
        .filter((part) => part !== undefined)
        .join(` · `);
    return { count: attention.owed, tooltip, tone: attention.tone };
};

/** Whether the reader may change what PostHog holds, and say yes to a step in production. */
export const maintainer = (): boolean => [`owner`, `maintainer`].includes(host().sandbox.tier());

// The card the agents board draws while an agent is started on `finding`, from its press until the agent's own card arrives.
export const fixCardOf = (finding: Finding): AgentLaunchCard => ({ title: titleOf(finding), note: finding.lane === `decide` ? t(`row.deciding`) : t(`row.starting`) });

/** What a press of the fix button asks: the caret's pick (or the standing model, for a booked run), its verb, its booking. */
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
    readonly finding: Finding;
    readonly request: FixRequest;
}

export function useHealth() {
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
    const press = (verb: `resolve` | `dismiss` | `snooze`) =>
        useMutation({ mutationFn: (finding: Finding) => post<{ readonly ok: true }>(routes.finding(finding.id, verb), undefined), onSettled: settle });

    return {
        snapshot: computed(() => data.value),
        error: computed(() => error.value?.message),
        isPending,
        refresh: useMutation({
            mutationFn: () => post<Snapshot>(routes.refresh, undefined),
            onSuccess: (snapshot) => queryClient.setQueryData(spec.queryKey, snapshot),
            onSettled: settle,
        }),
        fix: useMutation({ mutationFn: ({ finding, request }: FixPress) => post<FixResponse>(routes.finding(finding.id, `fix`), request), onSettled: settle }),
        resolve: press(`resolve`),
        dismiss: press(`dismiss`),
        snooze: press(`snooze`),
        wire: useMutation({
            mutationFn: (connection: string) => post<{ readonly created: number }>(routes.wire(connection), { origin: api.sandbox.origin() ?? window.location.origin }),
            onSettled: settle,
        }),
    };
}
