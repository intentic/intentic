import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { doorStanding } from "./doorStanding";

const facts = (home: string, machineId: string): Device[`facts`] => ({ os: `Arch Linux`, arch: `x64`, shell: `/bin/sh`, home, roots: [home], machineId });
const UNREAD = `ic could not list this device's sandboxes: Docker did not answer within 20s.`;
const windows: Device = { key: `rog`, label: `rog`, hostId: `rog`, card: `rog`, online: true, platform: `windows`, facts: facts(`C:\\Users\\ada`, `m-rog-0123456789`), sandboxes: [] };
const distro: Device = { key: `rog-wsl`, label: `Arch Linux`, hostId: `rog::wsl:arch`, card: `rog`, online: true, platform: `linux`, facts: facts(`/home/ada`, `m-rog-0123456789`), sandboxes: [] };
const unread = ({ sandboxes: _listed, ...device }: Device): Device => ({ ...device, sandboxesUnread: UNREAD });

test(`says nothing of a door in good order, and names the computer, not its distro, where that one cannot list`, () => {
    expect(doorStanding([windows, distro], `work`, `rog::wsl:arch`)).toBeUndefined();
    expect(doorStanding([unread(windows), unread(distro)], `work`, `rog::wsl:arch`)).toEqual({ kind: `strained`, name: `rog`, said: UNREAD });
});

test(`names what keeps the fix from being a button, the nearest cause first`, () => {
    const syncing: Device = {
        key: `ada-pc`,
        label: `ada-pc`,
        platform: `linux`,
        report: { hostname: `ada-pc`, os: `linux`, pairings: [{ sandboxId: `work`, mode: `sync`, localDir: `/home/ada/work` }], ports: [], agent: { running: true, installed: `1.0.0` }, capturedAt: 0 },
    };
    expect(doorStanding([syncing, unread(windows)], `work`, undefined)).toEqual({ kind: `unconnected`, name: `ada-pc`, card: `linux` });
    expect(doorStanding([unread(windows)], `work`, undefined)).toEqual({ kind: `unlisted`, name: `rog`, said: UNREAD });
    const away: Device = { ...windows, online: false };
    const server: Device = { ...distro, key: `z440`, label: `z440`, hostId: `z440`, card: `z440`, facts: facts(`/home/ada`, `m-z440-0123456789`) };
    expect(doorStanding([away, server], `work`, undefined)).toEqual({ kind: `offline`, name: `rog` });
    // Two away is a guess, and none away is no computer of theirs.
    expect(doorStanding([away, { ...server, online: false }], `work`, undefined)).toEqual({ kind: `nobody` });
    expect(doorStanding([server], `work`, undefined)).toEqual({ kind: `nobody` });
});
