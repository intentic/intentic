import type { AgentLaunchCard, ViewBadge } from "@intentic/extension-api";
import { sandboxPoll } from "@intentic/extension-api";
import type { AgentRunBooking, AgentRunChoice } from "@intentic/extension-ui";
import { runPickOf } from "@intentic/sandbox-contract/schemas/agent";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { host } from "./host";
import { t } from "./i18n.js";
import { owesReader } from "./owed";
import { type FixRequest, type FixResponse, type Problem, routes, type Snapshot } from "./wire";

/* THE VIEW'S DATA: the backend's last round joined with the agents on it, and the presses. The badge, the Inbox's rows
   and whether there is a view at all read the same snapshot on a poll of their own from activation. */

export const OPERATIONS_FIX = `operations-fix`;

// The backend reads every minute.
const POLL_MS = 60_000;

export const snapshotQuery = () => ({
    queryKey: host().sandbox.key(`operations`, `snapshot`),
    queryFn: (): Promise<Snapshot> => host().backend.json<Snapshot>(routes.snapshot),
});

export const post = <T>(path: string, body: FixRequest = {}): Promise<T> =>
    host().backend.json<T>(path, { method: `POST`, headers: { "content-type": `application/json` }, body: JSON.stringify(body) });

const { state: polled, start: startPoll, refresh: refreshPoll } = sandboxPoll<Snapshot | undefined>({
    host,
    everyMs: POLL_MS,
    initial: () => undefined,
    read: async (api) => api.sandbox.fetch({ ...snapshotQuery(), staleTime: 0 }),
});
export { polled, refreshPoll, startPoll };

export const badge = (): ViewBadge | undefined => {
    const now = Date.now();
    const owed = (polled.value?.problems ?? []).filter((problem) => owesReader(problem, now));
    return owed.length === 0
        ? undefined
        : { count: owed.length, tooltip: t(`badge.owed`, { count: owed.length }, owed.length), tone: owed.some(({ severity }) => severity === `danger`) ? `danger` : `warning` };
};

/** Whether the reader may hide a problem for everybody, and say yes to a step in production. */
export const maintainer = (): boolean => [`owner`, `maintainer`].includes(host().sandbox.tier());

export const fixCardOf = (problem: Problem): AgentLaunchCard => ({ title: problem.title, note: t(`row.starting`) });

/** What a press of the run button asks: the caret's pick (or the standing model, for a booked run), its verb, its booking. */
export const fixRequestOf = (pick: AgentRunChoice | undefined, standing: AgentRunChoice, mode: FixResume | undefined, booking: AgentRunBooking | undefined): FixRequest => {
    const named = pick ?? (booking !== undefined && standing.model !== `` ? standing : undefined);
    return { pick: named === undefined ? undefined : runPickOf(named), mode, sendAt: booking?.sendAt, sendAtReopen: booking?.sendAtReopen };
};

export interface FixPress {
    readonly problem: Problem;
    readonly request: FixRequest;
}

export function useOperations() {
    const api = host();
    const queryClient = useQueryClient();
    const spec = snapshotQuery();
    // allow(product-polling): nothing tells this view that the backend's state or the agents roster moved; paused while the
    // tab is hidden, and a press refreshes at once.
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
            mutationFn: () => post<Snapshot>(routes.refresh),
            onSuccess: (snapshot) => queryClient.setQueryData(spec.queryKey, snapshot),
            onSettled: settle,
        }),
        fix: useMutation({ mutationFn: ({ problem, request }: FixPress) => post<FixResponse>(routes.problem(problem.id, `fix`), request), onSettled: settle }),
        hide: useMutation({ mutationFn: (problem: Problem) => post<{ readonly ok: true }>(routes.problem(problem.id, problem.hidden ? `show` : `hide`)), onSettled: settle }),
    };
}
