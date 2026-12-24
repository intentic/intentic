import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { deviceConnections, isDeviceConnection } from "./deviceConnections";

// The gap this closes: a machine reached only by desktop sync is a real, live device, and Capabilities used to show
// no trace of it while the Devices board showed it as live. Both now read the same list.

const NOW = 1_700_000_000_000;

const report = (overrides: Partial<NonNullable<Device[`report`]>> = {}): Device[`report`] => ({
    hostname: `radarsu-rog`,
    os: `linux`,
    pairings: [],
    ports: [],
    agent: { running: true, installed: `1.252.0` },
    capturedAt: NOW,
    ...overrides,
});

// A machine that arrived through the sync door alone: an enrollment, a report, and no capability behind it.
const synced = (overrides: Partial<Device> = {}): Device => ({
    key: `radarsu-rog`,
    label: `radarsu-rog`,
    sync: { machine: `radarsu-rog`, mode: `sync`, seenAt: NOW },
    platform: `linux`,
    report: report(),
    ...overrides,
});

test(`lists a sync-only machine on the tile it would be connected on`, () => {
    const [row] = deviceConnections([synced()], NOW);
    expect(row).toMatchObject({ entryId: `linux`, title: `radarsu-rog`, machine: `radarsu-rog`, note: `no command access` });
    expect(isDeviceConnection(row?.id ?? ``)).toBe(true);
});

test(`leaves out machines a tile already accounts for`, () => {
    // Connected as a device: the tile lists it the ordinary way, as an instance of itself.
    expect(deviceConnections([synced({ hostId: `radarsu-rog`, online: true })], NOW)).toEqual([]);
    // Reached only by a host capability, never enrolled for sync: likewise already a connection.
    expect(deviceConnections([{ key: `omen`, label: `omen`, hostId: `omen`, online: true, platform: `windows` }], NOW)).toEqual([]);
});

// No tile exists for it, so there is nowhere for the row to lead; the Devices board stays the place every machine
// appears whatever it runs.
test(`leaves out a machine whose platform has no tile`, () => {
    expect(deviceConnections([synced({ platform: `macos` })], NOW)).toEqual([]);
    expect(deviceConnections([synced({ platform: undefined })], NOW)).toEqual([]);
});
