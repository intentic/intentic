import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";

const { desyncRegistry, registry, setAgents } = await import("../../../models/fleet/useAgents-registry");
const { setDaemonBoot } = await import("../../../client/sandbox/useDaemonBoot");
const { dropKeptRoster, rosterAfterBoot, rosterFrame } = await import("./bootRoster");

const summary = (id: string, updatedAt = 1_000): AgentSummary => ({
    id,
    status: `idle`,
    provider: `claude`,
    harness: `native`,
    updatedAt,
    attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
});
const boot = (ready: boolean): void => {
    setDaemonBoot({ ready, startedAt: 1_000, steps: [] });
    rosterAfterBoot();
};
const ids = (): string[] => registry.value.map((agent) => agent.id);

// A daemon answers its stream before it has read its conversations, so the first roster of every wake is empty. Applied,
// it wiped the board a returning reader was looking at, and the page went black for the rest of the boot.
describe(`the roster of a daemon still booting`, () => {
    beforeEach(() => resetSandboxScope());

    it(`leaves the board of the last visit alone until the daemon is ready, then replaces it`, () => {
        setAgents([summary(`a1`), summary(`a2`)], 40);
        desyncRegistry();
        boot(false);
        rosterFrame({ kind: `agents`, agents: [], rev: 0 });
        expect(ids()).toEqual([`a1`, `a2`]);
        rosterFrame({ kind: `agents`, agents: [summary(`a1`), summary(`a3`)], rev: 1 });
        expect(ids()).toEqual([`a1`, `a2`]);
        boot(true);
        expect(ids()).toEqual([`a1`, `a3`]);
    });

    it(`keeps the cards that moved after the last whole roster`, () => {
        boot(false);
        rosterFrame({ kind: `agents`, agents: [summary(`a1`)], rev: 1 });
        rosterFrame({ kind: `agentsChanged`, agents: [summary(`a1`, 9_000)], rev: 2, since: 1 });
        boot(true);
        expect(registry.value[0]?.updatedAt).toBe(9_000);
    });

    it(`is dropped with the connection that sent it`, () => {
        boot(false);
        rosterFrame({ kind: `agents`, agents: [summary(`gone`)], rev: 1 });
        dropKeptRoster();
        boot(true);
        expect(ids()).toEqual([]);
    });

    it(`is applied as it comes once ready, and from a daemon that says nothing of its boot`, () => {
        rosterFrame({ kind: `agents`, agents: [summary(`a1`)], rev: 1 });
        expect(ids()).toEqual([`a1`]);
    });
});
