import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import type { BackupDoor } from "../../../../models/sandbox/devices/backups/deviceBackups";
import type { DeviceConcern } from "../../../../models/sandbox/devices/deviceAttention";
import { machineRows } from "../../../../models/sandbox/devices/deviceRows";
import { listedDevice } from "../../../../testing/listedDevice";
import { mapDoors } from "./mapDoors";
import { defaultPart, errandsOf, mapLayout, memoryBar, memorySlices, partExists, partOf, partValue, usedBeside } from "./machineMap";
import type { MapPort } from "./useMachinePorts";

const NOW = 1_700_000_000_000;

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

describe(`a distro asleep beside a Windows that answers`, () => {
    it(`is no errand, and is one again once nothing on the computer answers`, () => {
        const [side] = machineOf([]).environments;
        const asleep = { side: { ...side!, device: { ...side!.device, key: `rog::wsl:Arch`, online: false } }, title: `Arch`, concerns: [concern(`gap`, `info`)] };
        expect(errandsOf([{ side: side!, title: `Windows`, concerns: [] }, asleep], [], () => undefined)).toEqual([]);
        expect(errandsOf([asleep], [], () => undefined).map((errand) => errand.key)).toEqual([`rog::wsl:Arch:gap`]);
    });
});

describe(`the bars, all on the computer's own scale`, () => {
    const GIB = 1024 ** 3;
    const sized = (slug: string, used: number | undefined, cap?: number): DeviceSandbox => ({
        ...container(slug),
        ...(used === undefined ? {} : { usage: { memoryBytes: used * GIB } }),
        ...(cap === undefined ? {} : { resources: { memoryBytes: cap * GIB, cpus: 4, privileged: false, gpu: false, hostRuntime: [], overlayRuntime: [] } }),
    });
    const layoutOf = (sandboxes: DeviceSandbox[]) => mapLayout(machineOf(sandboxes).groups, sandboxes, []);
    const barOf = (sandbox: DeviceSandbox, total: number | undefined) => memoryBar(layoutOf([sandbox]).here[0]!, total);

    it(`draws what a sandbox takes over what it may take, as shares of the computer`, () => {
        expect(barOf(sized(`work`, 4, 16), 32 * GIB)).toEqual({ parts: [{ id: `work`, share: 0.125 }], ceiling: 0.5, full: false });
        expect(barOf(sized(`work`, 4), 32 * GIB)).toEqual({ parts: [{ id: `work`, share: 0.125 }], ceiling: undefined, full: false });
    });

    it(`is full against its own ceiling, and no longer than the computer`, () => {
        expect(barOf(sized(`work`, 3.8, 4), 32 * GIB)?.full).toBe(true);
        expect(barOf(sized(`work`, 40, 64), 32 * GIB)).toEqual({ parts: [{ id: `work`, share: 1 }], ceiling: 1, full: false });
    });

    it(`draws none where the computer or the sandbox did not say`, () => {
        expect(barOf(sized(`work`, 4), undefined)).toBeUndefined();
        expect(barOf(sized(`work`, undefined, 16), 32 * GIB)).toBeUndefined();
    });

    it(`adds up to the total under them`, () => {
        expect(memorySlices(layoutOf([sized(`work`, 4), sized(`docs`, 8), sized(`idle`, undefined)]), 32 * GIB)).toEqual([
            { id: `docs`, share: 0.25 },
            { id: `work`, share: 0.125 },
        ]);
    });

    it(`says a unit once where both figures share it`, () => {
        expect(usedBeside(6.2 * GIB, 16 * GIB)).toBe(`6.2`);
        expect(usedBeside(614 * GIB, 2048 * GIB)).toBe(`614 GiB`);
        expect(usedBeside(3.8 * GIB, undefined)).toBe(`3.8 GiB`);
    });
});

describe(`what else the computer has`, () => {
    const port = (kind: MapPort[`kind`], over: Partial<MapPort> = {}): MapPort => ({ kind, icon: `screen`, label: kind, lit: true, ...over });
    const door = (daily?: boolean): BackupDoor => ({
        hostId: `rog`,
        online: true,
        restore: false,
        deletes: false,
        generations: false,
        device: { ...computer([]), facts: { os: `Arch Linux`, arch: `x64`, shell: `zsh`, home: `/home/ada`, roots: [], ...(daily === undefined ? {} : { sandboxBackups: daily }) } },
    });
    const said = (ports: MapPort[], daily?: boolean) =>
        mapDoors(ports, door(daily), NOW).map((each) => [each.kind, each.lit, each.state?.text]);

    it(`says where each stands`, () => {
        expect(said([port(`remote`), port(`sound`, { lit: false }), port(`camera`, { lit: false, count: { value: 1, tone: `danger`, label: `1 watching now` } })], true)).toEqual([
            [`remote`, true, `on`],
            [`sound`, false, `off`],
            [`camera`, true, `1 watching now`],
            [`backups`, true, `every day`],
        ]);
        expect(said([port(`remote`, { count: { value: 4, tone: `warning`, label: `4 settings would stop remote access` } })], false)).toEqual([
            [`remote`, true, `4 to fix`],
            [`backups`, false, `off`],
        ]);
    });

    it(`counts the sandboxes whose backups somebody has to look at, and not one that only has no copy outside`, () => {
        const at = NOW - 3_600_000;
        const damaged: DeviceSandbox = { ...container(`work`), backups: { check: { at, result: `damaged` } } };
        const asking: DeviceSandbox = { ...container(`play`), backups: { generations: [{ id: `ab12cd34`, at }] } };
        const base = door(true);
        const state = (sandboxes: DeviceSandbox[]) => mapDoors([], { ...base, generations: true, device: { ...base.device, sandboxes } }, NOW)[0]?.state;
        expect(state([damaged, asking])).toEqual({ text: `1 to fix`, tone: `warning` });
        expect(state([asking])).toEqual({ text: `every day` });
    });

    it(`says nothing of backups the computer did not report, and offers none it cannot make`, () => {
        expect(said([])).toEqual([[`backups`, true, undefined]]);
        expect(mapDoors([], undefined, NOW)).toEqual([]);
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
