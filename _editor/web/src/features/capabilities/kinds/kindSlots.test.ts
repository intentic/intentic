// Pins the editor's per-kind UI registry: every kind has an entry, and the kinds bearing each slot are the ones the
// page, the form, the row and a need's card branched on by name before the registry, so moving a branch into a slot
// moved no kind in or out of it.
import { PEER_KINDS } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import { type CapabilityKind, CapabilityKindSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { KIND_SLOTS, type KindSlots, slotsOf } from "./kindSlots";

const bearing = (slot: keyof KindSlots): CapabilityKind[] => CapabilityKindSchema.options.filter((kind) => slotsOf(kind)[slot] !== undefined);

it(`pairs exactly the peer kinds, each live-link kind through its own link, and only a computer follows a new name`, () => {
    expect(bearing(`pairing`)).toEqual([...PEER_KINDS]);
    expect([KIND_SLOTS.vpn.liveLinks, KIND_SLOTS.netdisk.liveLinks]).toEqual([`vpn`, `netdisk`]);
    expect(PEER_KINDS.filter((kind) => slotsOf(kind).pairing?.renames === true)).toEqual([`device`]);
});

it(`refuses a member's wallet save before any write, and asks the host only for a GPU`, async () => {
    const preflight = jest.fn(async () => ({ checked: true, ok: false, message: `no GPU here` }));
    const context = { hosted: false, ownsSandbox: false, preflight, capture: jest.fn() };

    expect(slotsOf(`wallet`).refuseSave?.(context)).toMatchObject({ tone: `warning` });
    expect(slotsOf(`wallet`).refuseSave?.({ ...context, ownsSandbox: true })).toBeUndefined();
    expect(slotsOf(`docker`).beforeSave?.({ id: `docker`, kind: `docker`, config: { gpu: `off` } }, context)).toBeUndefined();
    await expect(slotsOf(`docker`).beforeSave?.({ id: `docker`, kind: `docker`, config: { gpu: `on` } }, context)).rejects.toThrow(`no GPU here`);
    expect(context.capture).toHaveBeenCalledWith(`gpu_capability_blocked`, { hosted: false });
});
