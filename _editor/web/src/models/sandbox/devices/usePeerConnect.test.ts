// A paired-machine roster is one cache entry per door and sandbox: every dialog and row that names these machines reads
// it, the daemon's push of the door's domain refreshes it, and a read that fails is said rather than drawn as no machines.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { effectScope, type EffectScope } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { namedSandboxRpc } from "../../../testing/sandboxRpcFake";

// Every call the page makes, by the procedure's name.
const rpc = jest.fn<(procedure: string, input?: unknown) => Promise<object>>();
// allow(editor-module-mock): the doors are paired and polled through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: namedSandboxRpc(rpc) }));

const { HOST_DOOR, usePeerConnect } = await import(`./usePeerConnect`);
const { signalConnection } = await import(`../../../client/sandbox/useSandbox`);
const { queryClient } = await import(`../../../lib/queryPersistence`);
await import(`../../../lib/pushInvalidation`);

const host = (id: string, online: boolean) => ({ id, platform: `linux`, online, environments: [{ key: `native`, online }] });
const roster = (...ids: string[]) => ({ hosts: ids.map((id) => host(id, true)) });

let scope: EffectScope | undefined;
const inScope = <T>(read: () => T): T => {
    scope = effectScope();
    return scope.run(read)!;
};
const reads = (procedure: string): number => rpc.mock.calls.filter(([called]) => called === procedure).length;

beforeEach(() => {
    rpc.mockReset();
    signalConnection({ kind: `frame`, at: Date.now() });
    queryClient.setDefaultOptions({ queries: { ...queryClient.getDefaultOptions().queries, retry: false } });
});
afterEach(() => {
    scope?.stop();
    scope = undefined;
    queryClient.clear();
});

describe(`connecting one`, () => {
    it(`mints the pairing for that id, with the code and the moment both lapse`, async () => {
        rpc.mockImplementation(async (procedure) => (procedure === `peers.pairHost` ? { token: `tok`, code: `ABCD1234`, expiresIn: 600 } : roster()));
        const { connect, pairToken, pairCode, pairExpiresAt, pairId } = inScope(() => usePeerConnect(HOST_DOOR));
        const before = Date.now();
        await connect(`rog`);
        expect(rpc).toHaveBeenCalledWith(`peers.pairHost`, { query: { id: `rog` } });
        expect([pairToken.value, pairCode.value, pairId.value]).toEqual([`tok`, `ABCD1234`, `rog`]);
        expect(pairExpiresAt.value).toBeGreaterThanOrEqual(before + 600_000);
    });

    it(`forgets the token on close, so a stale command cannot be copied`, async () => {
        rpc.mockImplementation(async (procedure) => (procedure === `peers.pairHost` ? { token: `tok`, expiresIn: 600 } : roster()));
        const { connect, close, pairToken, pairExpiresAt } = inScope(() => usePeerConnect(HOST_DOOR));
        await connect(`rog`);
        close();
        expect([pairToken.value, pairExpiresAt.value]).toEqual([undefined, undefined]);
    });

    it(`drops a mint that answers after the panel closed, or after another machine was asked for`, async () => {
        const slow = Promise.withResolvers<object>();
        rpc.mockImplementation(async (procedure, input) =>
            procedure !== `peers.pairHost` ? roster() : JSON.stringify(input).includes(`rog`) ? slow.promise : { token: `omen's` },
        );
        const { connect, close, pairToken, minting } = inScope(() => usePeerConnect(HOST_DOOR));
        const abandoned = connect(`rog`);
        close();
        expect(minting.value).toBe(false);
        await connect(`omen`);
        slow.resolve({ token: `rog's` });
        await abandoned;
        expect(pairToken.value).toBe(`omen's`);
    });
});

describe(`revoking one`, () => {
    it(`throws a refusal, since a revoke that did not take leaves the machine able to connect, and still reads again`, async () => {
        rpc.mockResolvedValue(roster(`rog`));
        const { revoke, peers } = inScope(() => usePeerConnect(HOST_DOOR));
        await waitFor(() => expect(peers.value).toHaveLength(1));
        rpc.mockImplementation(async (procedure) => {
            if (procedure === `peers.removeHost`) {
                throw new SandboxHttpError(404, `no such device`);
            }
            return roster(`rog`);
        });

        await expect(revoke(`rog`)).rejects.toMatchObject({ status: 404, message: `no such device` });
        expect(reads(`peers.hosts`)).toBe(2);
    });
});
