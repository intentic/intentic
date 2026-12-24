import { ref } from "vue";
import type { FleetAgent } from "../../../../../models/fleet/useAgents-fleet";
import { fleetAgent } from "../../../../../testing/fleetAgent";
import { useFamilyArchive } from "../familyArchive";

// One tap archived an agent and its seven children with nothing said; a family now asks first, with the count.
const FAMILY = [`lead`, `child-1`, `child-2`];
const setup = (over: Partial<FleetAgent> = {}) => {
    const cards = new Map([...FAMILY, `alone`].map((id) => [id, fleetAgent(id, over)]));
    const archive = jest.fn(async (_ids?: readonly string[], _options?: { readonly receipt?: boolean }) => undefined);
    const familyIds = (of: FleetAgent): string[] => (of.id === `lead` ? FAMILY : [of.id]);
    return { family: useFamilyArchive({ archive, familyIds, agentById: (id) => cards.get(id), coarse: ref(true) }), archive };
};

it(`asks before archiving a card with children, by id as by its own press, and archives nothing once cancelled`, async () => {
    const { family, archive } = setup();
    await family.requestIds([`lead`]);
    expect(family.pending.value).toEqual({ ids: FAMILY, title: `agent lead`, children: 2, automation: undefined });
    family.cancel();
    await family.confirm();
    expect(archive).not.toHaveBeenCalled();

    await family.requestIds([`lead`]);
    await family.confirm();
    expect(archive.mock.calls).toEqual([[FAMILY, { receipt: true }]]);
    expect(family.pending.value).toBeUndefined();
});

it(`names an automation's runs by the automation, only when nothing else rides the card`, async () => {
    const { family } = setup({ origin: { automationId: `x-follow`, provider: `schedule` } });
    await family.requestIds([`lead`]);
    expect(family.pending.value?.automation).toBe(`x-follow`);
});

it(`archives a card with no children, several named together and the lane's Clear at once`, async () => {
    const { family, archive } = setup();
    await family.requestIds([`alone`]);
    await family.requestIds([`lead`, `alone`]);
    await family.requestIds(undefined);
    expect(archive.mock.calls).toEqual([[[`alone`], { receipt: true }], [[...FAMILY, `alone`], { receipt: true }], [undefined]]);
});
