import type { SandboxEvacuatePlan, SandboxMovePlanAnswer } from "@intentic/sandbox-contract/schemas/device-move";
import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";
import { listedDevice } from "../../../../testing/listedDevice";
import { machineRows } from "../deviceRows";
import { type Placement, type PlacementColumn, placementOf } from "./devicePlacement";
import { evacuable, evacuationStarted, evacuationTargets, evacuationWords, evacueeState, fitsIn, foldEvacuationLine, goingSlugs } from "./evacuation";

// "Move all to…": which computer has the room for everything on another, what the plan says before the press, and the
// run folded from its stream.

const NOW = 1_700_000_000_000;
const GIB = 1024 ** 3;

const facts = (freeGib: number, overrides: Partial<DeviceFacts> = {}): DeviceFacts => ({
    os: `Linux`,
    arch: `x64`,
    shell: `/bin/bash`,
    home: `/home/ada`,
    roots: [`/home/ada`],
    features: [`sandbox-move`, `sandbox-move-pq`, `sandbox-move-warm`],
    engine: { memoryBytes: 32 * GIB, cpus: 8 },
    disk: { path: `/var/lib/docker`, freeBytes: freeGib * GIB, totalBytes: 1000 * GIB },
    ...overrides,
});

const box = (slug: string, diskGib: number): DeviceSandbox => ({
    slug,
    name: slug,
    container: `intentic-sandbox-${slug}`,
    running: false,
    image: `ghcr.io/intentic/sandbox:latest`,
    usage: { diskBytes: diskGib * GIB },
});

const computer = (key: string, freeGib: number, sandboxes: DeviceSandbox[] = []): Device =>
    listedDevice({ key, label: key, hostId: key, online: true, manages: true, facts: facts(freeGib), sandboxes });

const board = (devices: readonly Device[]): Placement => placementOf(machineRows([...devices], undefined, NOW), undefined, NOW);

const column = (placement: Placement, key: string): PlacementColumn => {
    const found = placement.columns.find((entry) => entry.key === key);
    if (found === undefined) {
        throw new Error(`no column ${key}`);
    }
    return found;
};

test(`keeps a tenth of the target free, as the daemon does, and lets unknown room through`, () => {
    expect(fitsIn(90, 100)).toBe(true);
    expect(fitsIn(91, 100)).toBe(false);
    expect(fitsIn(1_000, undefined)).toBe(true);
});

test(`weighs every other computer by its room for everything on this one`, () => {
    const placement = board([computer(`rog`, 100, [box(`a`, 60), box(`b`, 40)]), computer(`omen`, 300), computer(`small`, 100)]);
    const targets = evacuationTargets(placement, column(placement, `rog`));
    expect(targets.map((target) => [target.key, target.verdict.kind])).toEqual([
        [`omen`, `fits`],
        [`small`, `cannot`],
    ]);
    expect(targets[0]?.verdict.words).toBe(`Fits · 300 GiB free`);
    expect(targets[1]?.verdict.words).toBe(`Can't · not enough disk, 10 GiB short`);
});

test(`offers "Move all to…" on a column with sandboxes, when another computer takes them`, () => {
    const placement = board([computer(`rog`, 100, [box(`a`, 1)]), computer(`omen`, 300)]);
    expect(evacuable(placement, column(placement, `rog`))).toBe(true);
    expect(evacuable(placement, column(placement, `omen`))).toBe(false);
    const alone = board([computer(`rog`, 100, [box(`a`, 1)])]);
    expect(evacuable(alone, column(alone, `rog`))).toBe(false);
});

type PlanOk = Extract<SandboxMovePlanAnswer, { ok: true }>;
const moveOk = (slug: string, bytes: number, self = false): PlanOk => ({
    ok: true,
    slug,
    label: slug,
    from: { hostId: `rog`, name: `rog` },
    to: { hostId: `omen`, name: `omen` },
    bytes,
    running: true,
    warm: true,
    base: false,
    self,
});

const plan = (overrides: Partial<SandboxEvacuatePlan> = {}): SandboxEvacuatePlan => ({
    from: { hostId: `rog`, name: `rog` },
    to: { hostId: `omen`, name: `omen` },
    sandboxes: [
        { slug: `a`, label: `a`, plan: moveOk(`a`, 60 * GIB) },
        { slug: `gpu`, label: `gpu`, plan: { ok: false, message: `omen has no GPU.` } },
        { slug: `me`, label: `me`, plan: moveOk(`me`, 40 * GIB, true) },
    ],
    totalBytes: 100 * GIB,
    freeBytes: 300 * GIB,
    fits: true,
    ...overrides,
});

test(`says the room against what they hold, how many stay, and whether to offer the press`, () => {
    expect(evacuationWords(plan())).toEqual({ room: `Together they hold 100 GiB; omen has 300 GiB free.`, staying: 1, go: true, sharedWhy: undefined });
    const tight = evacuationWords(plan({ freeBytes: 100 * GIB, fits: false }));
    expect(tight.go).toBe(false);
    expect(tight.room).toContain(`they don't fit`);
    expect(evacuationWords(plan({ sandboxes: [{ slug: `gpu`, label: `gpu`, plan: { ok: false, message: `no` } }] })).go).toBe(false);
});

test(`says once that none can go, and a reason they all share once`, () => {
    const old = { ok: false as const, message: `omen's agent is older.` };
    const words = evacuationWords(
        plan({
            sandboxes: [
                { slug: `a`, label: `a`, plan: old },
                { slug: `b`, label: `b`, plan: old },
            ],
            totalBytes: 0,
        }),
    );
    expect(words).toEqual({ room: `None of them can go to omen.`, staying: 2, go: false, sharedWhy: `omen's agent is older.` });
    expect(evacuationWords(plan()).sharedWhy).toBeUndefined();
});

test(`follows the run: which one goes, the page's own handover, and the summary`, () => {
    expect(goingSlugs(plan())).toEqual([`a`, `me`]);
    let progress = evacuationStarted(`rog`, plan());
    expect(progress.order.map((entry) => entry.slug)).toEqual([`a`, `me`]);
    progress = foldEvacuationLine(progress, { kind: `sandbox`, slug: `a`, label: `a`, index: 0, count: 2 });
    expect(evacueeState(progress, `a`)).toEqual({ kind: `going` });
    expect(evacueeState(progress, `me`)).toEqual({ kind: `waiting` });
    progress = foldEvacuationLine(progress, { kind: `sandbox`, slug: `me`, label: `me`, index: 1, count: 2 });
    progress = foldEvacuationLine(progress, { kind: `move`, slug: `me`, line: { kind: `progress`, side: `daemon`, step: `handover` } });
    expect(progress.handover).toBe(true);
    const ended = foldEvacuationLine(progress, { kind: `done`, moved: [`a`], failed: [{ slug: `gpu`, message: `omen has no GPU.` }] });
    expect(evacueeState(ended, `gpu`)).toEqual({ kind: `failed`, message: `omen has no GPU.` });
    expect(evacueeState(ended, `a`)).toEqual({ kind: `moved` });
});
