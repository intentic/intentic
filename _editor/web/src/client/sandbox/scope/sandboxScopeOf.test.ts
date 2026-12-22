// The doors `sandboxScopeOf(id)` hands out aim where the id says at the moment of each call, and for the active sandbox's
// id they are its own: no `at`, the same key, so one read is never two entries.
import { unref } from "vue";
import * as actualSandboxRpc from "../sandboxRpc";
import type { ProcedureInput, ProcedureOutput, SandboxCallContext } from "../sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

const attentionMine = jest.fn<(input: ProcedureInput<`agents.attentionMine`>, options?: { context?: SandboxCallContext }) => Promise<ProcedureOutput<`agents.attentionMine`>>>();
// Snapshotted before the mock replaces the module: a namespace is a live binding.
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock(`../sandboxRpc`, () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ agents: { attentionMine } }) }));

const { activeSandboxId } = await import("../../../app/storage/activeSandbox");
const { rpcKey } = await import("../../../lib/queryKeys");
const { sandboxScopeOf } = await import("./sandboxScopeOf");
const { dropSandboxScope, perSandbox } = await import("./perSandbox");

beforeEach(() => {
    attentionMine.mockReset().mockResolvedValue({ needsYou: 0, working: 0 });
    activeSandboxId.value = `a`;
});

it(`aims another sandbox's calls by id, as background, read at call time`, async () => {
    const scope = sandboxScopeOf(`b`);
    await scope.rpc.agents.attentionMine();
    expect(attentionMine.mock.calls[0]?.[1]?.context).toEqual({ at: `b`, background: true });
    // The window switched to it: the same scope now aims nowhere, and its key is the active one's.
    activeSandboxId.value = `b`;
    await scope.rpc.agents.attentionMine();
    expect(attentionMine.mock.calls[1]?.[1]?.context).toEqual({ background: true });
    expect(scope.at()).toBeUndefined();
    // `rpcKey` carries the active id as a ref, which vue-query reads through.
    expect(scope.key(`agents.attentionMine`)).toEqual(rpcKey(`agents.attentionMine`).map((part) => unref(part)));
});

it(`keeps a call's own context over the scope's`, async () => {
    await sandboxScopeOf(`b`).rpc.agents.attentionMine(undefined, { context: { background: false } });
    expect(attentionMine.mock.calls[0]?.[1]?.context).toEqual({ at: `b`, background: false });
});

it(`answers one scope per id`, () => {
    expect(sandboxScopeOf(`b`)).toBe(sandboxScopeOf(`b`));
    expect(sandboxScopeOf(`c`)).not.toBe(sandboxScopeOf(`b`));
});

it(`forgets an id's state when it is dropped, and makes it afresh on the next ask`, () => {
    const disposed: string[] = [];
    const counts = perSandbox((id) => ({ id }), (_value, id) => disposed.push(id));
    const first = counts.of(`b`);
    expect(counts.of(`b`)).toBe(first);
    dropSandboxScope(`b`);
    expect(disposed).toEqual([`b`]);
    expect(counts.of(`b`)).not.toBe(first);
});
