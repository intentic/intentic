import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceConcern } from "../../../../models/sandbox/devices/deviceAttention";
import { machineRows } from "../../../../models/sandbox/devices/deviceRows";
import { REACH_SECTION } from "../../../../models/sandbox/devices/hostReach";
import { listedDevice } from "../../../../testing/listedDevice";
import { defaultPart, errandShown, errandsOf, mapLayout, memorySlices, partExists, partOf, partValue, samePart } from "./machineMap";

const GIB = 1024 ** 3;

// One computer holding three containers and the folder of a fourth that runs somewhere else.
const container = (slug: string, running: boolean, memory: { cap?: number; used?: number } = {}): DeviceSandbox => {
    const made: DeviceSandbox = { slug, container: `intentic-sandbox-${slug}`, running, image: `img:${slug}` };
    if (memory.cap !== undefined) {
        made.resources = { memoryBytes: memory.cap, privileged: false, gpu: false, hostRuntime: [], overlayRuntime: [] };
    }
    if (memory.used !== undefined) {
        made.usage = { memoryBytes: memory.used };
    }
    return made;
};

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

const concern = (key: string, tone: DeviceConcern[`tone`], jump?: string): DeviceConcern => {
    const made = { key, tone, icon: `moon`, text: `${key} wants a hand` } as const satisfies DeviceConcern;
    return jump === undefined ? made : { ...made, jump: { id: jump, label: `Review` } };
};

describe(`the open part, as the address writes it`, () => {
    it(`reads back every part it writes`, () => {
        for (const part of [{ kind: `sandbox`, id: `work-a` }, { kind: `side`, key: `rog::wsl:Arch` }, { kind: `runners` }, { kind: `remote` }] as const) {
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

    it(`tells a part from another by what it names`, () => {
        expect(samePart({ kind: `sandbox`, id: `a` }, { kind: `sandbox`, id: `a` })).toBe(true);
        expect(samePart({ kind: `sandbox`, id: `a` }, { kind: `side`, key: `a` })).toBe(false);
        expect(samePart(undefined, undefined)).toBe(false);
    });
});

describe(`the engine's plates`, () => {
    it(`sizes a plate by the square root of what it may take, never under a GiB`, () => {
        const machine = machineOf([
            container(`big`, true, { cap: 16 * GIB, used: 6 * GIB }),
            container(`small`, true, { cap: 4 * GIB, used: GIB }),
            container(`tiny`, true, { cap: GIB / 4 }),
        ]);
        const layout = mapLayout(machine.groups, machine.environments.flatMap((side) => side.device.sandboxes ?? []), []);
        const weight = (slug: string): number | undefined => layout.here.find((tile) => tile.group.sandboxId === slug)?.weight;
        // Four times the memory is twice the width: every plate keeps room for its name.
        expect(weight(`big`)).toBe(4);
        expect(weight(`small`)).toBe(2);
        expect(weight(`tiny`)).toBe(1);
        expect(layout.here.find((tile) => tile.group.sandboxId === `big`)?.usedBytes).toBe(6 * GIB);
    });

    it(`draws the sandbox serving the page first, then the running ones, and keeps a folder for elsewhere off the engine`, () => {
        const machine = machineOf([container(`b-stopped`, false), container(`c-running`, true), container(`a-running`, true), container(`self`, false)]);
        const layout = mapLayout(machine.groups, [], [`self`]);
        expect(layout.here.map((tile) => tile.group.sandboxId)).toEqual([`self`, `a-running`, `c-running`, `b-stopped`]);
        expect(layout.here[0]?.self).toBe(true);
        expect(layout.elsewhere.map((group) => group.sandboxId)).toEqual([`kept`]);
        expect(layout.idle).toEqual([]);
    });

    it(`cuts the memory bar per running plate, and gives what is not reported no slice`, () => {
        const machine = machineOf([container(`a`, true, { used: 8 * GIB }), container(`b`, true), container(`c`, false, { used: 4 * GIB })]);
        const containers = machine.environments.flatMap((side) => side.device.sandboxes ?? []);
        const layout = mapLayout(machine.groups, containers, []);
        expect(memorySlices(layout, 32 * GIB)).toEqual([{ id: `a`, share: 0.25 }]);
        expect(memorySlices(layout, undefined)).toEqual([]);
    });
});

describe(`what wants a hand`, () => {
    it(`puts the worst first, the sandboxes after the sides that warn, and upkeep last`, () => {
        const machine = machineOf([container(`work`, true)]);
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

    it(`sends a remote access concern to the part holding its checklist`, () => {
        const machine = machineOf([]);
        const [side] = machine.environments;
        const [reach] = errandsOf([{ side: side!, title: `Windows 11 Home`, concerns: [concern(`reach`, `warning`, REACH_SECTION)] }], [], () => undefined);
        expect(reach?.part).toEqual({ kind: `remote` });
        expect(reach?.who).toBe(`Windows 11 Home`);
        // Said by its side's row too, so either part being open hides it from the strip.
        expect(errandShown(reach!, { kind: `remote` })).toBe(true);
        expect(errandShown(reach!, { kind: `side`, key: `rog` })).toBe(true);
        expect(errandShown(reach!, { kind: `runners` })).toBe(false);
    });
});

describe(`the part the page opens on`, () => {
    it(`opens on the first errand that warns, never on upkeep`, () => {
        const machine = machineOf([container(`work`, true)]);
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
        const machine = machineOf([container(`work`, true)]);
        const wholes = new Set([`runners`] as const);
        expect(partExists({ kind: `sandbox`, id: `work` }, machine.groups, machine.environments, wholes)).toBe(true);
        expect(partExists({ kind: `sandbox`, id: `gone` }, machine.groups, machine.environments, wholes)).toBe(false);
        expect(partExists({ kind: `side`, key: `rog` }, machine.groups, machine.environments, wholes)).toBe(true);
        expect(partExists({ kind: `backups` }, machine.groups, machine.environments, wholes)).toBe(false);
        expect(partExists({ kind: `runners` }, machine.groups, machine.environments, wholes)).toBe(true);
    });
});
