import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { computed, ref } from "vue";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { namedSandboxRpc } from "../../../testing/sandboxRpcFake";

// The daemon's own word on what the person may do, kept while they are a member and let go of once the sandbox is theirs.

const tier = ref<MemberTier>(`maintainer`);
const actual = { ...(await import(`../useSandbox`)) };
jest.doMock(`../useSandbox`, () => ({
    ...actual,
    useSandbox: () => ({ ...actual.useSandbox(), active: computed(() => ({ id: `s1`, tier: tier.value })) }),
}));
const rpc = jest.fn<(procedure: string, input?: unknown) => Promise<object>>();
jest.doMock(`../sandboxRpc`, () => ({ sandboxRpc: namedSandboxRpc(rpc) }));

const { selfMember, selfSettled } = await import(`../useMembers`);
const { signalConnection } = actual;

describe(`selfMember`, () => {
    it(`drops the answer kept from when the person was a member, once the sandbox is handed to them`, async () => {
        signalConnection({ kind: `frame`, at: Date.now() });
        rpc.mockResolvedValue({ tier: `maintainer`, agents: `run`, edit: `all` });
        const self = selfMember();
        await waitFor(() => expect(self.value?.tier).toBe(`maintainer`));

        tier.value = `owner`;
        expect(self.value).toBeUndefined();
        expect(selfSettled().value).toBe(true);

        tier.value = `maintainer`;
        expect(self.value?.tier).toBe(`maintainer`);
    });
});
