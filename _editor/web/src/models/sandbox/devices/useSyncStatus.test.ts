// Desktop sync's state is one cache entry with two readers: the badges (`useSyncHealth`) and the Add device card
// (`useDesktopSync`). A daemon that cannot answer reads the same in both, and a failure is said instead of swallowed.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { SyncStatus } from "@intentic/sandbox-contract/schemas/devices";
import { effectScope, type EffectScope } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

const read = jest.fn<() => Promise<SyncStatus>>();
// allow(editor-module-mock): the sync state is read through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ desktopSync: { status: read } }) }));
// The streaming verbs and the fleet read beside the sync reads are not what this suite is about.
jest.doMock(`./useDevices`, () => ({ manageDeviceSandbox: jest.fn() }));

await import(`./useSyncStatus`);
const { useDesktopSync } = await import(`./useDesktopSync`);
const { signalConnection } = await import(`../../../client/sandbox/useSandbox`);
const { queryClient } = await import(`../../../lib/queryPersistence`);
await import(`../../../lib/pushInvalidation`);

let scope: EffectScope | undefined;
const inScope = <T>(use: () => T): T => {
    scope = effectScope();
    return scope.run(use)!;
};

beforeEach(() => {
    read.mockReset();
    signalConnection({ kind: `frame`, at: Date.now() });
    queryClient.setDefaultOptions({ queries: { ...queryClient.getDefaultOptions().queries, retry: false } });
});
afterEach(() => {
    scope?.stop();
    scope = undefined;
    queryClient.clear();
});

describe(`useSyncStatus`, () => {
    // Every daemon served carries sync, so a refused read is that failure, not a sandbox that cannot sync.
    it(`reports a refused read with its reason, and never as a sandbox that cannot sync`, async () => {
        read.mockRejectedValue(new SandboxHttpError(404, `Not Found`));
        const { available, statusError } = inScope(() => useDesktopSync());
        await waitFor(() => expect(statusError.value).toEqual(expect.any(String)));
        expect(available.value).toBeUndefined();
    });
});
