import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { listedDevice } from "./listedDevice";
import { machineRows } from "../models/sandbox/devices/deviceRows";
import { type Placement, type PlacementColumn, placementOf } from "../models/sandbox/devices/placement/devicePlacement";

export const NOW = 1_700_000_000_000;
export const GIB = 1024 ** 3;

// A Linux computer with room, whose agent can move sandboxes and back them up.
export const facts = (overrides: Partial<DeviceFacts> = {}): DeviceFacts => ({
    os: `Linux`,
    arch: `x64`,
    shell: `/bin/bash`,
    // allow(route-literal): the computer's home folder, no address of the app's.
    home: `/home/ada`,
    // allow(route-literal): the same folder.
    roots: [`/home/ada`],
    features: [`sandbox-move`, `sandbox-move-pq`, `sandbox-move-warm`, `backup-drive`, `restore-create`, `backup-delete`],
    sandboxBackups: true,
    engine: { memoryBytes: 32 * GIB, cpus: 8 },
    disk: { path: `/var/lib/docker`, freeBytes: 500 * GIB, totalBytes: 1000 * GIB },
    gpus: [],
    power: { at: NOW, utcOffsetMinutes: 0, findings: [] },
    ...overrides,
});

export const box = (slug: string, overrides: Partial<DeviceSandbox> = {}): DeviceSandbox => ({
    slug,
    name: slug,
    container: `intentic-sandbox-${slug}`,
    running: true,
    image: `ghcr.io/intentic/sandbox:latest`,
    usage: { memoryBytes: 2 * GIB, diskBytes: 20 * GIB },
    ...overrides,
});

export const computer = (key: string, overrides: Partial<Device> = {}): Device =>
    listedDevice({ key, label: key, hostId: key, online: true, manages: true, facts: facts(), sandboxes: [], ...overrides });

export const board = (devices: readonly Device[], ownSlug?: string): Placement =>
    placementOf(machineRows([...devices], undefined, NOW), ownSlug, NOW);

export const column = (placement: Placement, key: string): PlacementColumn => {
    const found = placement.columns.find((entry) => entry.key === key);
    if (found === undefined) {
        throw new Error(`no column ${key}`);
    }
    return found;
};
