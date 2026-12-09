import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { useQueryClient } from "@tanstack/vue-query";
import { computed, type MaybeRefOrGetter, type Ref, toValue } from "vue";
import { posting } from "../backendCall";
import { type CiVerdictResponse, VERDICT_ROUTE } from "../backendRoutes";
import { host } from "../host";

/* WHETHER A FAILED RUN IS THE CODE'S, asked before anyone presses Fix (2026-12-09). The press used to find out: it opened the
   agents board on a card standing in for the agent, then read the logs and refused with "Not a code failure", so the board
   had invited a press it was going to turn down. A row offering Fix asks the backend's verdict route, which reads the run
   as the press would (and keeps its logs, so the press reads them off disk), and offers Re-run instead when nothing in the
   code failed. Unknown (still reading, a daemon from before the route, a read that failed) is no verdict: the row offers
   Fix as it always did, and the press says any refusal itself. */

// A settled run's failure never changes, so its verdict is read once per board.
const SETTLED = Number.POSITIVE_INFINITY;

const verdictKey = (api: ReturnType<typeof host>, run: Pick<PipelineRun, "repo" | "runId">): readonly unknown[] =>
    api.sandbox.key(`pipelines.verdict`, run.repo, String(run.runId));

/** Why `run` is no code failure, in words; empty when the code failed; undefined while that is not known. */
export function useRunVerdict(run: Ref<PipelineRun>, enabled: MaybeRefOrGetter<boolean>) {
    const api = host();
    const { query } = api.sandbox.query({
        queryKey: computed(() => verdictKey(api, run.value)),
        queryFn: () => api.backend.json<CiVerdictResponse>(VERDICT_ROUTE, posting({ repo: run.value.repo, runId: run.value.runId })),
        enabled: () => api.backend.available !== false && toValue(enabled),
        staleTime: SETTLED,
        retry: 0,
    });
    return { notCode: computed((): readonly string[] | undefined => query.data.value?.notCode) };
}

/** Asks a run's verdict again: a press refused as no code failure means the row's verdict was missing or out of date. */
export function useVerdictRefresh() {
    const api = host();
    const queryClient = useQueryClient();
    return (run: Pick<PipelineRun, "repo" | "runId">): Promise<void> => queryClient.invalidateQueries({ queryKey: verdictKey(api, run) });
}
