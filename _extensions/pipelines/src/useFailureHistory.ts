import type { CiJobsResponse, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { useQueries } from "@tanstack/vue-query";
import { computed, type Ref } from "vue";
import { backendCall, posting } from "./backendCall";
import { JOBS_ROUTE } from "./backendRoutes";
import { failedOf, type JobFailureRun, recurringFailures } from "./failureHistory";
import { host } from "./host";

/* Which jobs keep breaking, across the runs on screen. */

export function useFailureHistory(runs: Ref<readonly PipelineRun[]>) {
    const api = host();

    // Only failed runs need their jobs fetched; a success has no failed jobs to name, and canceled/skipped are
    // not verdicts at all (see ciStreaks) so they neither extend nor break a streak.
    const terminal = computed(() => runs.value.filter((run) => run.status === `failed` || run.status === `success`));
    const failedRuns = computed(() => terminal.value.filter((run) => run.status === `failed`));

    // A list of reads whose length follows the runs on screen: `api.sandbox.query` is one read per call, so this one keeps the
    // gate on the sandbox answering by hand.
    const queries = useQueries({
        shallow: true,
        queries: computed(() =>
            failedRuns.value.map((run) => ({
                queryKey: api.sandbox.readKey(`ci.jobs`, { repo: run.repo, runId: run.runId }),
                queryFn: (): Promise<CiJobsResponse> => backendCall<CiJobsResponse>(api, JOBS_ROUTE, () => api.sandbox.rpc.ci.jobs({ repo: run.repo, runId: run.runId }), posting({ repo: run.repo, runId: run.runId })),
                enabled: api.sandbox.reachable(),
                staleTime: 60_000,
            })),
        ),
    });

    const history = computed((): JobFailureRun[] => {
        const jobsByRun = new Map<number, CiJobsResponse | undefined>(failedRuns.value.map((run, index) => [run.runId, queries.value[index]?.data]));
        // A passing run failed nothing, known without asking, and it is what ends a streak.
        const entryOf = (run: PipelineRun): JobFailureRun => ({
            repo: run.repo,
            branch: run.branch,
            createdAt: run.createdAt,
            failed: run.status === `success` ? [] : failedOf(run, jobsByRun.get(run.runId)?.jobs),
        });
        return terminal.value.map(entryOf);
    });

    return {
        recurring: computed(() => recurringFailures(history.value)),
    };
}
