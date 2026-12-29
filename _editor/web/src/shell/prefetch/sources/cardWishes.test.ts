import "@intentic/testing/dom";
import type { AgentChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";

const { queryClient } = await import(`../../../lib/queryPersistence`);
const { agentChangesKey } = await import(`../../../features/agents/review/useAgentChanges`);
const { cardWishes } = await import(`./cardWishes`);

// SAFETY: the wishes read a card's id, branch and seal alone.
const card = (branch?: string): FleetAgent => ({ id: `a1`, branch }) as FleetAgent;
const wished = (agent: FleetAgent, focused = true): string[] => cardWishes(agent, focused).map(({ key }) => key);
const hold = (review: Pick<AgentChanges, `absorbed` | `repos`>): void => void queryClient.setQueryData(agentChangesKey(`a1`), review);

afterEach(() => queryClient.clear());

test(`the focused card asks for its transcript, and for its review where it has a branch to diff`, () => {
    expect(wished(card())).toEqual([`agent:a1:transcript`]);
    expect(wished(card(`agent/a1`))).toEqual([`agent:a1:transcript`, `agent:a1:changes`]);
});

test(`any other card asks for its transcript alone, a review of it already in hand included`, () => {
    expect(wished(card(`agent/a1`), false)).toEqual([`agent:a1:transcript`]);
    hold({ absorbed: 2, repos: [] });
    expect(wished(card(`agent/a1`), false)).toEqual([`agent:a1:transcript`]);
});

test(`where the work went is asked once the review in hand holds nothing but committed files`, () => {
    const agent = card(`agent/a1`);
    hold({ absorbed: 0, repos: [] });
    expect(wished(agent)).not.toContain(`agent:a1:history`);
    hold({ absorbed: 2, repos: [{ repo: `root`, branch: `agent/a1`, changes: [], modules: [] }] });
    expect(wished(agent)).not.toContain(`agent:a1:history`);

    hold({ absorbed: 2, repos: [] });
    expect(wished(agent)).toEqual([`agent:a1:transcript`, `agent:a1:changes`, `agent:a1:history`]);
});
