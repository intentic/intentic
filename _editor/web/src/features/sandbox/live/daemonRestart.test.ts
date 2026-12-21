import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { ref } from "vue";

// Needs jsdom: the stream router's import chain reaches the app's environment read at module eval.

// Mocks the router, analytics and sandbox client so only the wire between the stream router and the fleet store is
// exercised.
jest.doMock("../../../router", () => ({ router: { push: jest.fn() } }));
jest.doMock("../../../app/analytics", () => ({ track: jest.fn(), replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));
const activeSandboxId = ref<string | undefined>(undefined);
const reachable = ref(false);
jest.doMock("../../../client/sandbox/useSandbox", () => ({
    useSandbox: () => ({ activeSandboxId, reachable }),
    sandboxKey: (...parts: unknown[]) => [...parts, `sbx-1`],
}));
// Declared outside the factory with a path-only signature: the real `sandboxJson<T>` is generic, and an
// implementation returning one concrete shape cannot satisfy it.
const sandboxJsonMock = jest.fn(async (..._args: unknown[]): Promise<unknown> => ({}));
// Every name the app's graph imports from the daemon client, since bun links an ESM import against exactly what
// this factory returns; only the two below are ever called here.
jest.doMock("../../../client/sandbox/sandboxClient", () => ({
    sandboxJson: (...args: unknown[]) => sandboxJsonMock(...args),
    sandboxRequest: jest.fn(),
    sandboxBlob: jest.fn(),
    sandboxUpload: jest.fn(),
    sandboxError: jest.fn(async () => new Error(`unused`)),
}));

import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { useAgents } from "../../../models/fleet/useAgents";
import { setAgents } from "../../../models/fleet/useAgents-registry";
import { queryClient } from "../../../lib/queryPersistence";
import type { ProviderCapacity } from "@intentic/sandbox-contract/schemas/providers/capacity";
import { providerCapacities, setCapacitySnapshot } from "../../../models/providers/providerAccounts";
import { setDaemonRoutes } from "../../../client/sandbox/useDaemonRoutes";
import { applySystemEvent } from "./systemEvents";

// A daemon restart resets the roster's revision counter; `setAgents` drops anything below this tab's mark, and the
// reset lives on the hello frame since a rebuild demotes the client without the stream's failure path.
const SANDBOX = `sbx-1`;

const summary = (id: string, updatedAt: number): AgentSummary => ({
    id,
    status: `idle`,
    provider: `claude`,
    harness: `native`,
    updatedAt,
    attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
});

const hello = (): void => applySystemEvent({ kind: `hello`, workspaceId: `workspace`, build: `build-1` }, SANDBOX);
const roster = (agents: AgentSummary[], rev: number): void => applySystemEvent({ kind: `agents`, agents, rev }, SANDBOX);
// The roster's own cards, excluding the chat's client-only draft (a card before it's an agent).
const ids = (): string[] =>
    useAgents()
        .fleet.value.filter((agent) => agent.status !== `draft`)
        .map((agent) => agent.id);

beforeEach(() => {
    resetSandboxScope();
    sandboxJsonMock.mockReset();
});

it(`takes the roster of a daemon that started counting again`, () => {
    // A tab that has been open a while: hundreds of published changes deep into one daemon's line.
    setAgents([summary(`a1`, 1_000)], 800);

    hello(); // the reconnect — to a daemon that has just been rebuilt, numbering from scratch
    roster([summary(`a1`, 2_000), summary(`a2`, 2_000)], 1);

    expect(ids()).toEqual([`a1`, `a2`]);
});

it(`ignores a roster read answering for the daemon it has already left`, async () => {
    setAgents([summary(`a1`, 1_000)], 800);
    // Two reads answer for two daemons: the stale one under test, and the hello's own pull on the new line.
    const answers: (() => void)[] = [];
    sandboxJsonMock.mockImplementation(
        async () =>
            new Promise((resolve) => {
                const rev = answers.length === 0 ? 900 : 1;
                answers.push(() => resolve({ agents: [summary(`a1`, 1_000)], rev }));
            }),
    );

    const inFlight = useAgents().refresh(); // issued to the daemon that is about to go away
    hello(); // …which it does, and the connection that replaces it starts a new line
    for (const answer of answers) {
        answer();
    }
    await inFlight;
    await Promise.resolve();

    // The stale answer's revision 900 must not have become the mark the new daemon has to beat.
    roster([summary(`a1`, 2_000), summary(`a2`, 2_000)], 2);
    expect(ids()).toEqual([`a1`, `a2`]);
});

// A rebuilt daemon's change frames count from its own first roster, not from wherever the old line had reached.
it(`follows a restarted daemon's change frames on from its first roster`, () => {
    setAgents([summary(`a1`, 1_000)], 800);

    hello();
    roster([summary(`a1`, 2_000)], 1);
    applySystemEvent({ kind: `agentsChanged`, agents: [summary(`a2`, 3_000)], rev: 2, since: 1 }, SANDBOX);

    expect(ids().toSorted()).toEqual([`a1`, `a2`]);
});

// Cached reads are taken as true between frames (staleTime, queryPersistence), which puts the whole weight of freshness
// on the stream. A reconnect is the seam where that cache stops being evidence: frames sent while this browser was away
// are gone, and one hydrated from disk can be hours old.
it(`distrusts everything the cache holds when the stream reconnects`, () => {
    const key = [`held-across-a-reconnect`];
    queryClient.setQueryData<{ from: string }>(key, { from: `before the gap` });
    expect(queryClient.getQueryState(key)?.isInvalidated, `nothing has happened to it yet`).toBe(false);

    hello();

    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    // Still held, so an active screen repaints from it while the refetch runs rather than blanking.
    expect(queryClient.getQueryData<{ from: string }>(key)).toEqual({ from: `before the gap` });
});

// Each provider's capacity rides the stream as the daemon judges it again, numbered from the daemon's start: a window keeps
// the higher of two, and a reconnect, which may be to a daemon counting from one again, lets the next one in whatever it is.
describe(`the capacity frames`, () => {
    const capacity = (seq: number, placement: string): ProviderCapacity => ({ provider: `claude`, seq, judgedAt: 0, accounts: [], refusals: [], placement });
    const frame = (seq: number, placement: string): void => applySystemEvent({ kind: `capacity`, capacity: capacity(seq, placement) }, SANDBOX);

    afterEach(() => {
        setDaemonRoutes(undefined);
        setCapacitySnapshot({ providers: [] });
        queryClient.removeQueries({ queryKey: [`usage.placement`] });
    });

    it(`hold the newest a provider was judged at, whatever order they land in`, () => {
        frame(4, `newer`);
        frame(2, `older`);

        expect(providerCapacities.value[`claude`]?.placement).toBe(`newer`);
    });

    it(`take a restarted daemon's first one, numbered below the last the old process sent`, () => {
        frame(500, `old process`);

        hello();
        frame(1, `new process`);

        expect(providerCapacities.value[`claude`]?.placement).toBe(`new process`);
    });

    it(`are let go once the daemon a reconnect reaches no longer judges capacity`, () => {
        frame(3, `judged`);

        applySystemEvent({ kind: `hello`, workspaceId: `workspace`, build: `build-1`, routes: [`agents.list`] }, SANDBOX);

        expect(providerCapacities.value).toEqual({});
    });

    it(`stale every placement the window asked of that provider, and of no other`, () => {
        const asked = (provider: string) => [`usage.placement`, { provider, model: `opus` }, `unpersisted`, SANDBOX];
        queryClient.setQueryData(asked(`claude`), { account: `a`, judgedAt: 0 });
        queryClient.setQueryData(asked(`codex`), { account: `b`, judgedAt: 0 });

        frame(7, `moved`);

        expect([queryClient.getQueryState(asked(`claude`))?.isInvalidated, queryClient.getQueryState(asked(`codex`))?.isInvalidated]).toEqual([true, false]);
    });
});
