// jsdom: the query builders touch browser globals at import.
import "@intentic/testing/dom";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";

const { cardWishes } = await import(`./cardWishes`);

const card = (id: string, branch: string | undefined): FleetAgent => {
    // SAFETY: the fields a wish reads (id, status, branch, seal); the rest of a card is not read.
    return { id, status: `ready`, ...(branch === undefined ? {} : { branch }) } as unknown as FleetAgent;
};

const keys = (agent: FleetAgent): readonly string[] => cardWishes(agent, false).map((wish) => wish.key);

it(`reads a card's transcript, then the changes on its branch`, () => {
    expect(keys(card(`fern-1234`, `agent/fern-1234`))).toEqual([`agent:fern-1234:transcript`, `agent:fern-1234:changes`]);
});

// The daemon refuses a diff for a conversation in the shared tree, a refused read is held by nothing, and so every
// pass over the board asked again (2026-12-22: 64 of these in two days, each one pausing the loader).
it(`asks no changes of a conversation working in the shared tree, which has no branch to diff`, () => {
    expect(keys(card(`approvals-action-1`, undefined))).toEqual([`agent:approvals-action-1:transcript`]);
});
