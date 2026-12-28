import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { DEVICE_FEATURE_FILE_BROWSE } from "@intentic/sandbox-contract/schemas/hosts";
import { answers, fileComputersOf, openSide } from "./fileComputers";

const device = (key: string, more: Partial<Device> = {}): Device => ({
    key,
    label: key,
    hostId: key,
    card: key,
    online: true,
    platform: `linux`,
    ...more,
});
const facts = (hostname: string, features: string[], more: Partial<NonNullable<Device[`facts`]>> = {}): NonNullable<Device[`facts`]> => ({
    hostname,
    os: `Ubuntu 24.04`,
    arch: `x64`,
    shell: `/bin/bash`,
    home: `/home/ada`,
    roots: [`/home/ada`],
    features,
    ...more,
});
const BROWSES = [DEVICE_FEATURE_FILE_BROWSE];

it(`lists a computer whatever state it is in, those that can answer first`, () => {
    const computers = fileComputersOf([
        device(`away-mac`, { online: false }),
        device(`old-box`, { facts: facts(`old-box`, []) }),
        device(`rig`, { facts: facts(`rig`, BROWSES) }),
        device(`just-connected`),
    ]);
    expect(computers.map((computer) => [computer.key, computer.sides[0]?.state, answers(computer)])).toEqual([
        [`just-connected`, `ready`, true],
        [`rig`, `ready`, true],
        [`away-mac`, `away`, false],
        [`old-box`, `old`, false],
    ]);
});

it(`leaves out a machine the sandbox has no connection to`, () => {
    const { hostId: _none, ...synced } = device(`synced-only`);
    expect(fileComputersOf([synced])).toEqual([]);
});

it(`keeps a PC and its distro one computer, asked through a connection for each`, () => {
    const [computer, ...rest] = fileComputersOf([
        device(`pc`, { machineId: `m-1`, platform: `windows`, facts: facts(`pc`, [], { os: `Microsoft Windows 11 Home` }) }),
        device(`pc:wsl`, {
            hostId: `pc::wsl:arch`,
            card: `pc`,
            machineId: `m-1`,
            facts: facts(`pc`, BROWSES, { os: `Arch Linux`, wsl: { distro: `arch` } }),
        }),
    ]);
    expect(rest).toEqual([]);
    expect(computer?.sides.map(({ connection, state }) => [connection, state])).toEqual([
        [`pc`, `old`],
        [`pc::wsl:arch`, `ready`],
    ]);
    const sides = computer?.sides ?? [];
    expect([openSide(sides)?.connection, openSide(sides, `pc`)?.connection, openSide(sides, `gone`)?.connection, openSide([])]).toEqual([
        `pc::wsl:arch`,
        `pc`,
        `pc::wsl:arch`,
        undefined,
    ]);
});
