import { waitFor } from "@intentic/testing/bun";
import { ref } from "vue";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

const sandboxes = ref<{ id: string; name: string; lastSeenAt: string | null; hosted?: null; sleep?: unknown }[]>([]);
const activeSandboxId = ref<string | undefined>(`sbx-here`);
jest.doMock("../../../client/sandbox/useSandbox", () => ({ useSandbox: () => ({ sandboxes, activeSandboxId }) }));
const list = jest.fn();
const seen = jest.fn();
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc({ agents: { list, seen } }) }));
jest.doMock("../../../lib/queryPersistence", () => ({ queryClient: { setQueryData: jest.fn() } }));

const { markSeenAcross, otherBoxes, subscribe } = await import("./fleetAcross");

const none = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const agent = (over: Partial<AgentSummary>): AgentSummary =>
    ({ id: `a1`, status: `idle`, provider: `claude`, harness: `claude-code`, updatedAt: 1, attention: none, ...over }) as AgentSummary;

// `useAgents.markSeen` is a no-op for an agent in another box, since it only writes the roster this browser streams;
// that stopped being safe once a conversation could be held here and run there.
describe("marking an agent in another box as read", () => {
    const roster = (over: Partial<AgentSummary> = {}): { agents: AgentSummary[]; rev: number } => ({
        agents: [agent({ id: `a1`, updatedAt: 500, seenAt: 100, ...over })],
        rev: 1,
    });

    it("stamps this browser's copy and tells that box's own daemon", async () => {
        sandboxes.value = [
            { id: `sbx-here`, name: `Guest`, lastSeenAt: `2026-01-01T00:00:00Z` },
            { id: `sbx-other`, name: `Laptop`, lastSeenAt: `2026-01-01T00:00:00Z` },
        ];
        list.mockResolvedValue(roster());
        seen.mockResolvedValue(roster().agents[0]);
        const release = subscribe();
        await waitFor(() => expect(otherBoxes.value[0]?.state).toBe(`ready`));
        expect(otherBoxes.value[0]?.agents[0]?.seenAt).toBe(100);
        // Read from that box itself, and quietly: nobody is waiting on this poll, so it must never raise a sign-in.
        expect(list).toHaveBeenCalledWith(undefined, { context: { at: `sbx-other`, background: true } });

        markSeenAcross(`sbx-other`, `a1`);

        // The next poll is up to 45 seconds out; the read marker must update in this browser at once.
        expect(otherBoxes.value[0]?.agents[0]?.seenAt).toBeGreaterThan(100);
        expect(seen).toHaveBeenCalledWith({ id: `a1` }, { context: { at: `sbx-other`, background: true } });
        release();
    });

    // A box never read has no copy to stamp; writing to it would claim a roster nothing here has seen.
    it("says nothing to a box it has never read", () => {
        seen.mockClear();
        markSeenAcross(`sbx-unknown`, `a1`);
        expect(seen).not.toHaveBeenCalled();
    });
});
