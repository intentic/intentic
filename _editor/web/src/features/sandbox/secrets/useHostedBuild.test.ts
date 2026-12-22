// A HOSTED BUILD AS A RUN: the platform's status is all that tells of the build, and what the sandbox answers with is all
// that tells of the swap after it. What is pinned here is that the Environment row and the silence say the right one of
// the two, and that a build whose swap already landed announces no restart.
import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { HostedBuildState, HostedBuildStatus } from "@intentic/api-contract";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { nextTick } from "vue";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import * as actualSandboxRpc from "../../../client/sandbox/sandboxRpc";
import { signalConnection } from "../../../client/sandbox/useSandbox";
import { queryClient } from "../../../lib/queryPersistence";
import { hostedBuildKey } from "../../../models/sandbox/environment/hostedBuildKey";
import { restartExpected } from "../../../models/sandbox/live/sandboxRestart";
import { inSetup } from "../../../testing/inSetup";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { hubWorkRunning } from "../../../workbench/hub/hubWork";
import { forgetReturns } from "../../../workbench/operations/followReturn";
import { hubWorkKey } from "../../../workbench/operations/hubSection";
import { forgetOperations } from "../../../workbench/operations/operations";

let status: HostedBuildStatus = { build: null, applied: null };
// The overlay the sandbox answering runs.
let runs = `old`;
type Info = Awaited<ReturnType<actualSandboxRpc.SandboxRpc[`system`][`info`]>>;
const info = async (): Promise<Info> => ({ version: `1.0.0`, running: { bootedAt: 1, build: { base: `intentic-sandbox:1`, overlay: runs } } }) as Info;
const realSandboxRpc = { ...actualSandboxRpc };
// allow(editor-module-mock): the swap is heard through the plain client of the sandbox on screen; only its daemon stands in.
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ system: { info } }) }));
const { followHostedBuild } = await import("./useHostedBuild");
// The window's connection to the sandbox on screen, up or lost.
const reach = (up: boolean): void => signalConnection(up ? { kind: `frame`, at: Date.now() } : { kind: `disconnect` });
const api = { hostedBuildStatus: async () => status, hostedRebuild: () => Promise.reject(new Error(`nothing here starts a build`)) } as unknown as NonNullable<Parameters<typeof followHostedBuild>[1]>;

const ROW = hubWorkKey(`sandbox`, `environment`);
const building = (): HostedBuildState => ({ hash: `h1`, state: `building`, startedAt: new Date().toISOString() });
const built = (): HostedBuildState => ({ ...building(), state: `built`, finishedAt: new Date().toISOString() });

const says = async (next: HostedBuildStatus): Promise<void> => {
    status = next;
    queryClient.setQueryData(hostedBuildKey(`sb1`), next);
    await nextTick();
    await advanceTimersByTimeAsync(0);
};
const connection = async (up: boolean): Promise<void> => {
    reach(up);
    await nextTick();
    await advanceTimersByTimeAsync(0);
};

let stop: () => void;
beforeEach(() => {
    jest.useFakeTimers();
    activeSandboxId.value = `sb1`;
    reach(true);
    runs = `old`;
    status = { build: null, applied: null };
    ({ stop } = inSetup(() => followHostedBuild(() => `sb1`, api), {
        plugins: [(app) => app.use(VueQueryPlugin, { queryClient })],
    }));
});

afterEach(() => {
    stop();
    forgetReturns();
    forgetOperations();
    queryClient.clear();
    jest.useRealTimers();
    activeSandboxId.value = undefined;
});

it(`marks the Environment row while it builds, then says the restart it ends in until the sandbox answers on the image`, async () => {
    await says({ build: building(), applied: null });
    expect(hubWorkRunning(ROW, `sb1`)).toBe(`Building your environment`);
    // The machine can sleep and wake while the platform builds.
    await connection(false);
    await advanceTimersByTimeAsync(20 * 60_000);
    await connection(true);
    expect(hubWorkRunning(ROW, `sb1`)).toContain(`Building your environment`);

    await says({ build: built(), applied: `h1` });
    expect(restartExpected(`sb1`)?.quiet.title).toBe(`Restarting onto your new environment`);
    await connection(false);
    runs = `h1`;
    await connection(true);
    expect(restartExpected(`sb1`)).toBeUndefined();
    expect(hubWorkRunning(ROW, `sb1`)).toBeUndefined();
});

it(`announces no restart for a build whose swap already landed`, async () => {
    runs = `h1`;
    await says({ build: built(), applied: `h1` });
    expect(restartExpected(`sb1`)).toBeUndefined();
});

it(`ends with a build that failed, and with a swap that never came`, async () => {
    await says({ build: building(), applied: null });
    await says({ build: { ...building(), state: `failed`, error: `no` }, applied: null });
    expect(hubWorkRunning(ROW, `sb1`)).toBeUndefined();

    await says({ build: built(), applied: `h1` });
    expect(restartExpected(`sb1`)?.quiet.title).toBe(`Restarting onto your new environment`);
    await advanceTimersByTimeAsync(5 * 60_000);
    expect(restartExpected(`sb1`)).toBeUndefined();
});
