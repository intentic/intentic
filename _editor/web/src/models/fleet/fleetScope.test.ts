import { ref } from "vue";
import { fleetAgent } from "../../testing/fleetAgent";
import type { FleetAgent } from "./useAgents-fleet";

const sandboxes = ref<{ id: string; name: string; image: string | null; lastSeenAt: string | null }[]>([]);
const activeSandboxId = ref<string | undefined>(`sbx-here`);
const select = jest.fn();
jest.doMock("../../client/sandbox/useSandbox", () => ({ useSandbox: () => ({ sandboxes, activeSandboxId, select }) }));

// The store this reads from, stubbed to the shape its surfaces see; what it does with the network is fleetAcross's own
// business.
const otherBoxes = ref<unknown[]>([]);
jest.doMock("../sandbox/live/fleetAcross", () => ({
    otherBoxes,
    subscribe: jest.fn(),
    refreshAcross: jest.fn(),
    markSeenAcross: jest.fn(),
}));

const landOnAfterSwitch = jest.fn();
jest.doMock("../sandbox/sandboxScreen", () => ({ landOnAfterSwitch }));

const { isRemote, openInSandbox, otherFleet, sandboxesElsewhere } = await import("./fleetScope");
const { claim } = await import("./useAgents-provisional");

const boxOf = (id: string, over: Partial<FleetAgent>): unknown => ({ sandbox: { id }, agents: [fleetAgent(`a1`, over)] });
const checkedIn = (id: string, name: string) => ({ id, name, image: null, lastSeenAt: `2026-01-01T00:00:00Z` });

beforeEach(() => {
    otherBoxes.value = [];
    sandboxes.value = [checkedIn(`sbx-here`, `Guest`), checkedIn(`sbx-laptop`, `Laptop`)];
});

// A sandbox that never checked in has no daemon to read, so it isn't somewhere else to look.
it("counts another sandbox to place a conversation in only once it has checked in", () => {
    expect(sandboxesElsewhere.value).toBe(true);
    sandboxes.value = [checkedIn(`sbx-here`, `Guest`), { ...checkedIn(`sbx-half`, `Half`), lastSeenAt: null }];
    expect(sandboxesElsewhere.value).toBe(false);
});

// `open` and `unsent` are facts about a tab in this browser, never guessed for a summary read at a distance; `unread` is
// derivable, since the read marker lives on the daemon's entry.
it.each([
    [`worked since it was last opened`, { updatedAt: 500, seenAt: 100 }, true],
    [`still running`, { status: `running`, updatedAt: 500, seenAt: 100 }, false],
] as const)("reads another box's agent %s without claiming a tab for it", (_case, over, unread) => {
    otherBoxes.value = [boxOf(`sbx-laptop`, over)];
    expect(otherFleet.value[0]).toMatchObject({ open: false, unsent: false, sandboxId: `sbx-laptop`, unread });
});

// A box read at a distance is polled, so a press draws at once, and only on the box it was made in, since agent ids are
// minted per daemon.
it("draws a press on another box's card at once, and on no other box's card with the same id", () => {
    otherBoxes.value = [boxOf(`sbx-laptop`, { status: `error` }), boxOf(`sbx-desk`, { status: `error` })];
    const press = claim(`a1`, `sbx-laptop`, `land`);
    expect(otherFleet.value.map((card) => card.status)).toEqual([`landing`, `error`]);
    press.settle(false);
    expect(otherFleet.value.map((card) => card.status)).toEqual([`error`, `error`]);
});

// `undefined` and "the active one" mean the same thing and must never be told apart by accident.
it("reads a card with no box, or the active one, as this sandbox's own", () => {
    expect([undefined, `sbx-here`, `sbx-laptop`].map((sandboxId) => isRemote({ sandboxId }))).toEqual([false, false, true]);
});

// A switch lands on whatever that box was last showing, so pushing the route after would usually lose the race.
it("aims the landing at the agent, its id escaped, before it switches", () => {
    openInSandbox(`sbx-laptop`, `a/1?x`);
    expect(landOnAfterSwitch).toHaveBeenCalledWith(`sbx-laptop`, `/s/sbx-laptop/agents/a%2F1%3Fx`);
    expect(landOnAfterSwitch.mock.invocationCallOrder[0]).toBeLessThan(select.mock.invocationCallOrder[0]!);
});
