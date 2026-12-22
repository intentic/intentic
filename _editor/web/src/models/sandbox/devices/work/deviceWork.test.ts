// THE MARKS ABOUT A MACHINE, read off the operations ledger. What is pinned here is which card, row and tile a run turns:
// that it outlives the page that started it is the ledger's own promise, and an agent's update is agentPress.test.ts's.
import { nextTick } from "vue";
import { forgetOperations, holdOperation, type MachineWork } from "../../../../workbench/operations/operations";
import { devicesWorking, machineCalling, machineWork, sandboxesWorking } from "./deviceWork";

afterEach(forgetOperations);

let runs = 0;
const begin = (what: string, machines: MachineWork): (() => Promise<void>) => {
    runs += 1;
    const held = holdOperation(`devices/run/${runs}`, { what, machines });
    return async () => {
        held.end();
        await nextTick();
    };
};

it(`marks a run on its machine and its sandboxes until it ends, and nowhere else`, async () => {
    expect(machineWork(`rog`)).toBeUndefined();
    const end = begin(`Stopping work on rog`, { on: [`rog`], sandboxes: [`work`], doing: `Stopping work` });
    expect(machineWork(`rog`)).toBe(`Stopping work`);
    expect(sandboxesWorking(`rog`)).toEqual([`work`]);
    expect(machineCalling(`rog`)).toBe(true);
    expect(devicesWorking()).toBe(`Stopping work on rog`);
    expect(machineWork(`omen`)).toBeUndefined();
    expect(machineCalling(`omen`)).toBe(false);
    await end();
    expect(machineWork(`rog`)).toBeUndefined();
    expect(sandboxesWorking(`rog`)).toEqual([]);
    expect(devicesWorking()).toBeUndefined();
});

it(`marks no machine for a run that names none`, () => {
    holdOperation(`agents/one/land`, { what: `Landing` });
    expect(devicesWorking()).toBeUndefined();
});

// A move works on two computers at once: both cards turn and hold their buttons, and the rail counts one press.
it(`turns every machine a press works on, and counts it once`, async () => {
    const end = begin(`Moving work from rog to omen`, { on: [`rog`, `omen`], sandboxes: [`work`], doing: `Moving work to omen` });
    expect(machineWork(`omen`)).toBe(`Moving work to omen`);
    expect(sandboxesWorking(`omen`)).toEqual([`work`]);
    expect(machineCalling(`omen`)).toBe(true);
    expect(devicesWorking()).toBe(`Moving work from rog to omen`);
    await end();
    expect(machineCalling(`omen`)).toBe(false);
});

it(`counts rather than lists once more than one thing runs`, async () => {
    begin(`Pausing file syncing on rog`, { on: [`rog`], doing: `Pausing file syncing` });
    const second = begin(`Stopping work on omen`, { on: [`omen`], doing: `Stopping work` });
    expect(devicesWorking()).toBe(`2 running`);
    expect(machineWork(`rog`)).toBe(`Pausing file syncing`);
    await second();
    expect(devicesWorking()).toBe(`Pausing file syncing on rog`);
});
