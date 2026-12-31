import type { IntenticApi, SandboxQueryResult, SandboxQuerySpec } from "@intentic/extension-api";
import { loadedFrom } from "@intentic/extension-api";
import { CiRunParamSchema, type CiRunsResponse, type PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { QueryClient, useQuery, VueQueryPlugin } from "@tanstack/vue-query";
import { computed, createApp, effectScope, ref, toValue } from "vue";
import { bindHost } from "./host";
import { pipelineRun } from "./testing";
import { runOnScreen, useRun } from "./useRun";

// A link to a run opens it whether or not the daemon's list still holds it. On 2026-12-30 every link to an OS release, two and
// a half hours long on a repository with a hundred runs a day, opened on "isn't among the recent runs the sandbox keeps".

type Sandbox = IntenticApi[`sandbox`];

// The host over a list and a forge the test sets, its queries vue-query's own.
const panel = (list: PipelineRun[], forge: (runId: number) => Promise<PipelineRun>, available = true) => {
    const state = { list };
    const asked: number[] = [];
    const answer = async (path: string, init?: RequestInit): Promise<CiRunsResponse | { readonly run: PipelineRun }> => {
        if (path === `runs`) {
            return { repos: [], runs: state.list };
        }
        const { runId } = CiRunParamSchema.parse(JSON.parse(String(init?.body)));
        asked.push(runId);
        return { run: await forge(runId) };
    };
    const query = <T, Selected = T>({ queryKey, queryFn, enabled }: SandboxQuerySpec<T, Selected>) => {
        const wanted = computed(() => toValue(enabled) ?? true);
        const read = useQuery({ queryKey, queryFn, enabled: wanted, retry: false });
        const error = computed(() => (read.error.value === null ? undefined : String(read.error.value)));
        const loaded = computed(() => loadedFrom({ data: read.data.value, error: error.value, fetching: read.isFetching.value, wanted: wanted.value }, 0));
        // SAFETY: neither read under test reshapes its answer (`select`), so what is selected is the answer itself.
        return { query: read, loaded, error } as SandboxQueryResult<Selected>;
    };
    bindHost(
        unstubbed<IntenticApi>(`host`, {
            backend: unstubbed<IntenticApi[`backend`]>(`backend`, {
                available,
                // SAFETY: each path answers the shape the panel asks it for.
                json: async <T>(path: string, init?: RequestInit): Promise<T> => (await answer(path, init)) as T,
            }),
            sandbox: unstubbed<Sandbox>(`sandbox`, {
                rpc: unstubbed<Sandbox[`rpc`]>(`rpc`, { ci: unstubbed<Sandbox[`rpc`][`ci`]>(`ci`, { runs: async () => ({ repos: [], runs: state.list }) }) }),
                readKey: (procedure: string) => [procedure],
                key: (...parts: readonly unknown[]) => [...parts],
                query,
            }),
        }),
    );
    const client = new QueryClient();
    const app = createApp({});
    app.use(VueQueryPlugin, { queryClient: client });
    const scope = effectScope();
    const opened = app.runWithContext(() => scope.run(() => useRun(ref({ repo: `web`, runId: 7 }))))!;
    const close = (): void => {
        scope.stop();
        client.clear();
    };
    return { ...opened, state, asked, relist: () => client.invalidateQueries({ queryKey: [`ci.runs`] }), close };
};

const never = (): Promise<PipelineRun> => Promise.reject(new Error(`the forge was not to be asked`));

it(`asks the forge for a run the list does not hold, and says it is reading until it answers`, async () => {
    const answer = Promise.withResolvers<PipelineRun>();
    const tab = panel([pipelineRun({ runId: 42 })], () => answer.promise);
    expect(tab.run.value).toBeUndefined();
    await waitFor(() => expect(tab.asked).toEqual([7]));
    expect(tab.reading.value).toBe(true);
    answer.resolve(pipelineRun({ runId: 7, title: `OS release` }));
    await waitFor(() => expect(tab.run.value?.title).toBe(`OS release`));
    expect(tab.reading.value).toBe(false);
    // What the tab over it is named by, while it is open: the list has nothing to say of this run.
    const named = (): string | undefined => runOnScreen({ repo: `web`, runId: 7 }, { repos: [], runs: [] })?.title;
    await waitFor(() => expect(named()).toBe(`OS release`));
    tab.close();
    expect(named()).toBeUndefined();
});

it(`keeps a run that leaves the list on screen while its forge is asked`, async () => {
    const answer = Promise.withResolvers<PipelineRun>();
    const tab = panel([pipelineRun({ runId: 7, status: `running` })], () => answer.promise);
    await waitFor(() => expect(tab.run.value?.status).toBe(`running`));
    expect(tab.asked).toEqual([]);
    tab.state.list = [];
    await tab.relist();
    await waitFor(() => expect(tab.asked).toEqual([7]));
    expect([tab.run.value?.status, tab.reading.value]).toEqual([`running`, false]);
    answer.resolve(pipelineRun({ runId: 7, status: `failed` }));
    await waitFor(() => expect(tab.run.value?.status).toBe(`failed`));
    tab.close();
});

it.each([
    [`the forge refuses`, true, [7]],
    [`the sandbox has no backend to ask`, false, []],
])(`stops reading when %s`, async (_, available, asked) => {
    const tab = panel([], never, available);
    await waitFor(() => expect(tab.reading.value).toBe(false));
    expect(tab.run.value).toBeUndefined();
    expect(tab.asked).toEqual(asked);
    tab.close();
});
