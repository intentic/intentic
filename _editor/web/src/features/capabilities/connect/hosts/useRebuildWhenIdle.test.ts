// The page's half of "rebuild when they're idle": the wait is the sandbox's, so this only asks, withdraws, and keeps
// re-reading /environment while one is under way, since nothing else tells the page when the sandbox moves it along.
import "@intentic/testing/dom";
import type { Environment } from "@intentic/sandbox-contract/schemas/environment";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import { type App, createApp, defineComponent, nextTick, ref } from "vue";

const state = ref<Environment | undefined>(undefined);
const refetch = jest.fn(async (): Promise<void> => undefined);
jest.doMock(`../../../../models/sandbox/environment/useEnvironment`, () => ({
    ENVIRONMENT_KEY: [`environment`],
    useEnvironment: () => ({ state, query: { refetch } }),
}));
const queryClient = new QueryClient();
const rebuildWhenIdle = jest.fn(async (): Promise<Environment> => ({ waitsForAgents: true }));
const cancelRebuildWhenIdle = jest.fn(async (): Promise<Environment> => ({}));
// allow(editor-module-mock): the wait is asked for and called off through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ environment: { rebuildWhenIdle, cancelRebuildWhenIdle } }) }));

const { useRebuildWhenIdle } = await import("./useRebuildWhenIdle");

let app: App | undefined;
const use = (): ReturnType<typeof useRebuildWhenIdle> => {
    let used: ReturnType<typeof useRebuildWhenIdle> | undefined;
    app = createApp(
        defineComponent({
            setup: () => {
                used = useRebuildWhenIdle();
                return () => null;
            },
        }),
    );
    app.use(VueQueryPlugin, { queryClient });
    app.mount(document.createElement(`div`));
    return used!;
};

afterEach(() => {
    jest.useRealTimers();
    app?.unmount();
    app = undefined;
    state.value = undefined;
    refetch.mockClear();
    rebuildWhenIdle.mockClear();
    cancelRebuildWhenIdle.mockClear();
    queryClient.clear();
});

it(`asks the sandbox to hold the rebuild, and withdraws it, taking the environment it answers with`, async () => {
    const idle = use();
    await idle.ask(`rog`, `approved`);
    expect(rebuildWhenIdle).toHaveBeenCalledWith({ host: `rog`, hash: `approved` });
    expect(queryClient.getQueryData([`environment`])).toEqual({ waitsForAgents: true });
    await idle.cancel();
    expect(cancelRebuildWhenIdle).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData([`environment`])).toEqual({});
});

it(`offers the wait only where the sandbox says it can`, () => {
    const idle = use();
    expect(idle.supported.value).toBe(false);
    state.value = { waitsForAgents: true };
    expect(idle.supported.value).toBe(true);
});

it(`re-reads the environment while a rebuild waits or runs, and stops once it is settled`, async () => {
    jest.useFakeTimers();
    const idle = use();
    idle.followWait();
    await advanceTimersByTimeAsync(10_000);
    expect(refetch).not.toHaveBeenCalled();

    state.value = { waitsForAgents: true, rebuildWhenIdle: { host: `rog`, hash: `approved`, requestedAt: 1, phase: `waiting`, waitingOn: [`Build the API`] } };
    await nextTick();
    await advanceTimersByTimeAsync(10_000);
    expect(refetch).toHaveBeenCalledTimes(2);

    state.value = { waitsForAgents: true };
    await nextTick();
    await advanceTimersByTimeAsync(10_000);
    expect(refetch).toHaveBeenCalledTimes(2);
});

// "Apply now" rides the same route with `live`, which the sandbox hands to the device at once.
it(`asks for a live apply by the same route, saying so`, async () => {
    const idle = use();
    await idle.ask(`rog`, `approved`, true);
    expect(rebuildWhenIdle).toHaveBeenCalledWith({ host: `rog`, hash: `approved`, live: true });
});
