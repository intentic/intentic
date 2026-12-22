// Desktop sync's state is one cache entry with two readers: the badges (`useSyncHealth`) and the Add device card
// (`useDesktopSync`). A daemon that cannot answer reads the same in both, and a failure is said instead of swallowed.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { SyncStatus } from "@intentic/sandbox-contract/schemas/devices";
import { staleRuntimeQueryKeys } from "@intentic/sandbox-contract/state/runtime-state";
import { effectScope, type EffectScope } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

const read = jest.fn<() => Promise<SyncStatus>>();
// allow(editor-module-mock): the sync state is read through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ desktopSync: { status: read } }) }));
// The streaming verbs and the fleet read beside the sync reads are not what this suite is about.
jest.doMock(`./useDevices`, () => ({ manageDeviceSandbox: jest.fn() }));

const { useSyncStatus } = await import(`./useSyncStatus`);
const { useDesktopSync } = await import(`./useDesktopSync`);
const { signalConnection } = await import(`../../../client/sandbox/useSandbox`);
const { queryClient } = await import(`../../../lib/queryPersistence`);
const { invalidatePushedQueries } = await import(`../../../lib/pushInvalidation`);

const status = { enrolled: true, syncing: true, available: true, machines: [] };

let scope: EffectScope | undefined;
const inScope = <T>(use: () => T): T => {
    scope = effectScope();
    return scope.run(use)!;
};
const reads = (): number => read.mock.calls.length;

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
    it(`is one read, however many places draw from it`, async () => {
        read.mockResolvedValue(status);
        const [badges, card] = inScope(() => [useSyncStatus(), useDesktopSync()] as const);
        await waitFor(() => expect(badges.status.value?.syncing).toBe(true));
        expect(card.available.value).toBe(true);
        expect(reads()).toBe(1);
    });

    it(`is refreshed by the hosts push, which a sync key made or revoked announces`, async () => {
        read.mockResolvedValue({ ...status, syncing: false });
        const { status: current } = inScope(() => useSyncStatus());
        await waitFor(() => expect(current.value?.syncing).toBe(false));

        read.mockResolvedValue(status);
        for (const key of staleRuntimeQueryKeys([`hosts`])) {
            await invalidatePushedQueries(queryClient, { queryKey: [...key] });
        }

        await waitFor(() => expect(current.value?.syncing).toBe(true));
        expect(reads()).toBe(2);
    });

    // Every daemon served carries sync, so a refused read is that failure, not a sandbox that cannot sync.
    it(`reports a refused read with its reason, and never as a sandbox that cannot sync`, async () => {
        read.mockRejectedValue(new SandboxHttpError(404, `Not Found`));
        const { available, statusError } = inScope(() => useDesktopSync());
        await waitFor(() => expect(statusError.value).toEqual(expect.any(String)));
        expect(available.value).toBeUndefined();
    });

    it(`says why it could not be read, and does not call that a daemon with no sync`, async () => {
        read.mockRejectedValue(new Error(`tunnel down`));
        const { error, status: current } = inScope(() => useSyncStatus());
        await waitFor(() => expect(error.value).toBe(`tunnel down`));
        expect(current.value).toBeUndefined();
        const { available } = inScope(() => useDesktopSync());
        expect(available.value).toBeUndefined();
    });
});
