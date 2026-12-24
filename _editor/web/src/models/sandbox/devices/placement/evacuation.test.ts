import type { SandboxEvacuatePlan, SandboxMovePlanAnswer } from "@intentic/sandbox-contract/schemas/device-move";
import type { Device, DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { board, box as anyBox, column, computer as anyComputer, facts, GIB } from "../../../../testing/machines";
import { evacuationStarted, evacuationTargets, evacueeState, foldEvacuationLine, goingSlugs } from "./evacuation";

// "Move all to…": which computer has the room for everything on another, what the plan says before the press, and the
// run folded from its stream.

const box = (slug: string, diskGib: number): DeviceSandbox => anyBox(slug, { running: false, usage: { diskBytes: diskGib * GIB } });

const computer = (key: string, freeGib: number, sandboxes: DeviceSandbox[] = []): Device =>
    anyComputer(key, { facts: facts({ disk: { path: `/var/lib/docker`, freeBytes: freeGib * GIB, totalBytes: 1000 * GIB } }), sandboxes });

test(`weighs every other computer by its room for everything on this one`, () => {
    const placement = board([computer(`rog`, 100, [box(`a`, 60), box(`b`, 40)]), computer(`omen`, 300), computer(`small`, 100)]);
    const targets = evacuationTargets(placement, column(placement, `rog`));
    expect(targets.map((target) => [target.key, target.verdict.kind])).toEqual([
        [`omen`, `fits`],
        [`small`, `cannot`],
    ]);
    expect(targets[0]?.verdict.words).toBe(`Fits · 300 GiB free`);
    // A tenth of small's 1000 GiB disk stays free: of its 100 GiB free, none is room for the 100 GiB arriving.
    expect(targets[1]?.verdict.words).toBe(`Can't · not enough disk, 100 GiB short`);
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
