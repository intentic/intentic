// The runners list is a daemon read like any other: while the sandbox is out of reach it is not asked at all, rather than
// every minute into a daemon that is down, and it is asked the moment the sandbox answers again.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { effectScope, type EffectScope } from "vue";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

const runners = jest.fn(async () => ({ runners: [] }));
// allow(editor-module-mock): the runners are read through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ peers: { runners } }) }));
// The streaming verbs beside the list are not what this suite is about.
jest.doMock(`./useDevices`, () => ({ manageDeviceSandbox: jest.fn() }));

const { useRunners } = await import(`./useRunners`);
const { signalConnection } = await import(`../../../client/sandbox/useSandbox`);
const { classifyFailure } = await import(`../../../client/sandbox/connection`);
const { queryClient } = await import(`../../../lib/queryPersistence`);

let scope: EffectScope | undefined;
afterEach(() => {
    scope?.stop();
    scope = undefined;
    queryClient.clear();
});

test("an unreachable sandbox is not asked for its runners, and is asked once it answers again", async () => {
    signalConnection({ kind: `failed`, failure: classifyFailure({ message: `tunnel down` }), at: Date.now() });
    scope = effectScope();
    scope.run(() => useRunners());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(runners).toHaveBeenCalledTimes(0);

    signalConnection({ kind: `frame`, at: Date.now() });

    await waitFor(() => expect(runners).toHaveBeenCalledTimes(1));
});
