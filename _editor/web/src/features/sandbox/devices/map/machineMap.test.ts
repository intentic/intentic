import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceConcern } from "../../../../models/sandbox/devices/deviceAttention";
import { machineRows } from "../../../../models/sandbox/devices/deviceRows";
import { listedDevice } from "../../../../testing/listedDevice";
import { defaultPart, errandsOf, mapLayout, partExists, partOf, partValue } from "./machineMap";

// One computer holding containers and the folder of a sandbox that runs somewhere else.
const container = (slug: string): DeviceSandbox => ({ slug, container: `intentic-sandbox-${slug}`, running: true, image: `img:${slug}` });

const computer = (sandboxes: DeviceSandbox[]): Device => ({
    key: `rog`,
    label: `rog`,
    hostId: `rog`,
    online: true,
    platform: `linux`,
    sync: { machine: `rog`, mode: `sync`, seenAt: Date.now() },
    sandboxes,
    report: {
        hostname: `rog`,
        os: `linux`,
        pairings: [{ sandboxId: `kept`, mode: `sync`, localDir: `/home/ada/kept`, mutagenStatus: `watching` }],
        ports: [],
        agent: { running: true, installed: `1.183.0` },
        capturedAt: Date.now(),
    },
});

const machineOf = (sandboxes: DeviceSandbox[]) => {
    const [machine] = machineRows([listedDevice(computer(sandboxes))], undefined, Date.now());
    expect(machine?.key).toBe(`rog`);
    return machine!;
};

const concern = (key: string, tone: DeviceConcern[`tone`]): DeviceConcern => ({ key, tone, icon: `moon`, text: `${key} wants a hand` });

describe(`the open part, as the address writes it`, () => {
    it(`reads back every part it writes`, () => {
        for (const part of [{ kind: `sandbox`, id: `work-a` }, { kind: `side`, key: `rog::wsl:Arch` }, { kind: `runners` }, { kind: `remote` }, { kind: `about` }] as const) {
            expect(partOf(partValue(part))).toEqual(part);
        }
    });

    it(`names nothing for an address this build does not know`, () => {
        expect(partOf(undefined)).toBeUndefined();
        expect(partOf(`danger`)).toBeUndefined();
        expect(partOf(`sandbox:`)).toBeUndefined();
        expect(partOf(`:work`)).toBeUndefined();
        expect(partOf(`folder:work`)).toBeUndefined();
    });
});

describe(`what wants a hand`, () => {
    it(`puts the worst first, the sandboxes after the sides that warn, and upkeep last`, () => {
        const machine = machineOf([container(`work`)]);
        const [side] = machine.environments;
        const errands = errandsOf(
            [{ side: side!, title: undefined, concerns: [concern(`links`, `info`), concern(`agent`, `warning`), concern(`gap`, `danger`)] }],
            machine.groups,
            (group) => (group.sandboxId === `work` ? `port 5440 is taken` : undefined),
        );
        expect(errands.map((errand) => [errand.key, errand.tone])).toEqual([
            [`rog:gap`, `danger`],
            [`rog:agent`, `warning`],
            [`sandbox:work`, `warning`],
            [`rog:links`, `info`],
        ]);
        expect(errands[0]?.part).toEqual({ kind: `side`, key: `rog` });
        expect(errands[2]?.part).toEqual({ kind: `sandbox`, id: `work` });
    });
});

describe(`the part the page opens on`, () => {
    it(`opens on the first errand that warns, never on upkeep`, () => {
        const machine = machineOf([container(`work`)]);
        const [side] = machine.environments;
        const layout = mapLayout(machine.groups, [], []);
        const upkeep = errandsOf([{ side: side!, title: undefined, concerns: [concern(`links`, `info`)] }], [], () => undefined);
        expect(defaultPart(upkeep, layout, machine.environments)).toEqual({ kind: `sandbox`, id: `work` });
        const warning = errandsOf([{ side: side!, title: undefined, concerns: [concern(`agent`, `warning`)] }], [], () => undefined);
        expect(defaultPart(warning, layout, machine.environments)).toEqual({ kind: `side`, key: `rog` });
    });

    it(`falls back to a folder kept here, then to the computer's first side`, () => {
        const machine = machineOf([]);
        expect(defaultPart([], mapLayout(machine.groups, [], []), machine.environments)).toEqual({ kind: `sandbox`, id: `kept` });
        expect(defaultPart([], { here: [], runners: [], elsewhere: [], idle: [] }, machine.environments)).toEqual({ kind: `side`, key: `rog` });
    });

    it(`drops an address that names nothing on this computer`, () => {
        const machine = machineOf([container(`work`)]);
        const wholes = new Set([`runners`] as const);
        expect(partExists({ kind: `sandbox`, id: `work` }, machine.groups, machine.environments, wholes)).toBe(true);
        expect(partExists({ kind: `sandbox`, id: `gone` }, machine.groups, machine.environments, wholes)).toBe(false);
        expect(partExists({ kind: `side`, key: `rog` }, machine.groups, machine.environments, wholes)).toBe(true);
        expect(partExists({ kind: `backups` }, machine.groups, machine.environments, wholes)).toBe(false);
        expect(partExists({ kind: `runners` }, machine.groups, machine.environments, wholes)).toBe(true);
    });
});
