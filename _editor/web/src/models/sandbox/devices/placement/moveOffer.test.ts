import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { listedDevice } from "../../../../testing/listedDevice";
import { machineRows } from "../deviceRows";
import { type Placement, placementOf } from "./devicePlacement";
import { moveOffer } from "./moveOffer";

// When a machine's page and the Overview offer "Move to…": only where a move can happen, and held with why where it
// could and cannot now.

const NOW = 1_700_000_000_000;
const GIB = 1024 ** 3;

const facts = (overrides: Partial<DeviceFacts> = {}): DeviceFacts => ({
    os: `Linux`,
    arch: `x64`,
    shell: `/bin/bash`,
    home: `/home/ada`,
    roots: [`/home/ada`],
    features: [`sandbox-move`, `sandbox-move-pq`, `sandbox-move-warm`],
    engine: { memoryBytes: 32 * GIB, cpus: 8 },
    disk: { path: `/var/lib/docker`, freeBytes: 500 * GIB, totalBytes: 1000 * GIB },
    gpus: [],
    ...overrides,
});

const box = (slug: string, overrides: Partial<DeviceSandbox> = {}): DeviceSandbox => ({
    slug,
    name: slug,
    container: `intentic-sandbox-${slug}`,
    running: true,
    image: `ghcr.io/intentic/sandbox:latest`,
    usage: { memoryBytes: 2 * GIB, diskBytes: 20 * GIB },
    ...overrides,
});

const computer = (key: string, overrides: Partial<Device> = {}): Device =>
    listedDevice({ key, label: key, hostId: key, online: true, manages: true, facts: facts(), sandboxes: [], ...overrides });

const board = (devices: readonly Device[]): Placement => placementOf(machineRows([...devices], undefined, NOW), `docs`, NOW);

test(`offers every other computer, each with its verdict, where at least one takes it`, () => {
    const offer = moveOffer(board([computer(`rog`, { sandboxes: [box(`docs`)] }), computer(`omen`), computer(`studio`, { manages: false })]), `docs`);
    expect(offer.kind).toBe(`offered`);
    if (offer.kind === `offered`) {
        expect(offer.from.key).toBe(`rog`);
        expect(offer.targets.map((target) => [target.key, target.verdict.kind])).toEqual([
            [`omen`, `fits`],
            [`studio`, `cannot`],
        ]);
    }
});

test(`is absent where there is nowhere to go, and for what this board never moves`, () => {
    expect(moveOffer(board([computer(`rog`, { sandboxes: [box(`docs`)] })]), `docs`)).toEqual({ kind: `absent` });
    // A runner is the machine's own, and a sandbox no computer lists has no seat to move from.
    const runner = board([computer(`rog`, { sandboxes: [box(`ci`, { runnerOf: { url: `https://docs`, name: null } })] }), computer(`omen`)]);
    expect(moveOffer(runner, `ci`)).toEqual({ kind: `absent` });
    expect(moveOffer(runner, `elsewhere`)).toEqual({ kind: `absent` });
    expect(moveOffer(runner, undefined)).toEqual({ kind: `absent` });
});

test(`holds it with why while its own computer moves nothing, a move of it runs, or nothing takes it`, () => {
    const studio = board([computer(`studio`, { manages: false, sandboxes: [box(`docs`)] }), computer(`omen`)]);
    expect(moveOffer(studio, `docs`)).toEqual({ kind: `held`, why: `Can't move from studio: Manage sandboxes is off` });

    const both = board([computer(`rog`, { sandboxes: [box(`docs`)] }), computer(`omen`)]);
    expect(moveOffer(both, `docs`, `omen`)).toEqual({ kind: `held`, why: `Moving to omen` });

    const gpu = board([computer(`rog`, { facts: facts({ gpus: [{ name: `RTX 4090` }] }), sandboxes: [box(`docs`, { resources: { privileged: false, gpu: true, hostRuntime: [], overlayRuntime: [] } })] }), computer(`omen`)]);
    expect(moveOffer(gpu, `docs`)).toEqual({ kind: `held`, why: `No other computer can take it now` });
});
