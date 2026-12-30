import { isPipelineInFlight, type PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { computed, type Ref } from "vue";
import { posting } from "./backendCall";
import { RUN_ROUTE } from "./backendRoutes";
import { host } from "./host";
import { type RunRef, runOf } from "./runSide";
import { usePipelines } from "./usePipelines";

/* ONE RUN BY ITS NUMBER, whether or not the list holds it (2026-12-30). The daemon lists each repository's newest few runs,
   and on a busy one a release that takes hours has left them before it ends: every link to it then opened on "isn't among
   the recent runs". The list answers for a run on it; its forge is asked, through the backend, for one that is not. */

const POLL_MS = 45_000;
// A settled run moves only when somebody re-runs it.
const SETTLED_STALE_MS = 60_000;

const inFlight = (run: PipelineRun | undefined): boolean => run !== undefined && isPipelineInFlight(run.status);

export function useRun(ref: Ref<RunRef | undefined>) {
    const api = host();
    const { runs, repos, loaded: list } = usePipelines();
    const listed = computed(() => (ref.value === undefined ? undefined : runOf({ runs: runs.value, repos: repos.value }, ref.value)));
    const asks = computed(() => ref.value !== undefined && list.value.state !== `waiting` && listed.value === undefined && api.backend.available !== false);

    const { query, loaded: asked } = api.sandbox.query({
        queryKey: computed(() => api.sandbox.key(`pipelines.run`, ref.value?.repo ?? ``, String(ref.value?.runId ?? ``))),
        queryFn: () => api.backend.json<{ readonly run: PipelineRun }>(RUN_ROUTE, posting(ref.value!)),
        enabled: asks,
        // allow(product-polling): only an open tab's in-flight run that the list, which every `ci` push re-reads, does not hold.
        refetchInterval: ({ state }) => (inFlight(state.data?.run) ? POLL_MS : false),
        staleTime: SETTLED_STALE_MS,
        // A run its forge does not have stays missing, and the reader has the way to its page meanwhile.
        retry: 0,
    });

    // A run that leaves the list while it is read keeps what the list last said until its forge answers.
    const run = computed<PipelineRun | undefined>(
        (before) =>
            listed.value ?? query.data.value?.run ?? (before?.repo === ref.value?.repo && before?.runId === ref.value?.runId ? before : undefined),
    );

    return {
        run,
        runs,
        repos,
        // Nothing to say of the run yet: the list is not read, or its forge has not answered.
        reading: computed(() => run.value === undefined && (list.value.state === `waiting` || asked.value.state === `waiting`)),
    };
}
