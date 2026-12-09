import { localSandboxMemory } from "@intentic/sandbox-run";
import { type DeviceSandboxResources, resourcesSummary } from "@intentic/ui/device";
import {
    askFrom,
    capFromField,
    cpuBounds,
    defaultMemoryGib,
    defaultSwapGib,
    engineMemoryGib,
    formFrom,
    formProblems,
    gpuDropped,
    locksOf,
    MEMORY_BOUNDS,
    runningShape,
    sameShape,
    shapeSummary,
    SWAP_BOUNDS,
    liveOnly,
} from "@intentic/ui/sandbox-resources";

// Pins the resources form's arithmetic here (the kit that owns it has no test runner): what it starts from,
// refuses, and sends on Apply. Imported via the deep path, not the barrel, so this doesn't boot the component graph.

const GIB = 1024 ** 3;

// A container as the machine reports it: 12 GiB, 4 cores, privileged (the Docker capability demands it), no GPU.
const share = (overrides: Partial<DeviceSandboxResources> = {}): DeviceSandboxResources => ({
    memoryBytes: 12 * GIB,
    cpus: 4,
    privileged: true,
    gpu: false,
    hostRuntime: [],
    overlayRuntime: [`--privileged`],
    ...overrides,
});

// Memory has a 4 GiB floor and no ceiling; whole cores run from 1 to the engine's count, open when unmeasured.
test(`floors a memory cap without capping it, and bounds cores by the engine`, () => {
    expect(MEMORY_BOUNDS).toEqual({ min: 4 });
    expect(cpuBounds({ memoryBytes: 20 * GIB, cpus: 12 })).toEqual({ min: 1, max: 12 });
    expect(cpuBounds(undefined)).toEqual({ min: 1 });
});

// The empty field's default is the contract's own derived cap, on every engine size, the WSL guest's 19.53 GiB included.
test(`names the same default the run contract derives, and the engine's whole GiB`, () => {
    for (const bytes of [6 * GIB, 8 * GIB, 16 * GIB, 20479632 * 1024, 20 * GIB, 64 * GIB]) {
        const engine = { memoryBytes: bytes, cpus: 8 };
        expect(defaultMemoryGib(engine), String(bytes)).toBe(Number.parseInt(localSandboxMemory(bytes), 10));
        expect(engineMemoryGib(engine), String(bytes)).toBe(Math.floor(bytes / GIB));
    }
    expect(defaultMemoryGib(undefined)).toBeUndefined();
    expect(engineMemoryGib(undefined)).toBeUndefined();
});

// Caps round down to whole units; absent means the default (empty field). Switches hold the ask, so a
// docker-granted privilege and an owner-asked one both read as on.
test(`opens on the container's own share`, () => {
    expect(formFrom(share())).toEqual({ memoryGib: 12, cpus: 4, privileged: true, gpu: false });
    // 12.5 GiB rounds down to 12: rounding up would offer bytes the machine doesn't grant.
    expect(formFrom(share({ memoryBytes: 12.5 * GIB, cpus: 1.5 })).memoryGib).toBe(12);
    expect(formFrom(share({ cpus: 1.5 })).cpus).toBe(1);
    // Unbounded is the default, not zero: the hosted shape's container carries no cap at all.
    expect(formFrom(share({ memoryBytes: undefined, cpus: undefined }))).toMatchObject({ memoryGib: null, cpus: null });
});

// The one switch where ask and answer can disagree: a host without NVIDIA drops `--gpus`, so the container
// reports no GPU though it's still asked for. Stays on (not silently reset), so Apply doesn't restate an unwithdrawn
// wish.
test(`keeps a dropped GPU asked for, and says so`, () => {
    const dropped = share({ gpu: false, hostRuntime: [`--gpus=all`] });
    expect(formFrom(dropped).gpu).toBe(true);
    expect(gpuDropped(dropped)).toBe(true);
    // Granted, or never asked: nothing to say.
    expect(gpuDropped(share({ gpu: true, hostRuntime: [`--gpus=all`] }))).toBe(false);
    expect(gpuDropped(share())).toBe(false);
});

// Switches the approved environment demands are locked with a reason, not live and silently ignored on Apply;
// the owner's own asks stay unlocked.
test(`locks a privilege the approved environment demands, and only that one`, () => {
    expect(locksOf(share())).toEqual({ privileged: expect.stringContaining(`approved environment`) });
    expect(locksOf(share({ overlayRuntime: [`--privileged`, `--gpus=all`] }))).toEqual({
        privileged: expect.any(String),
        gpu: expect.any(String),
    });
    expect(locksOf(share({ privileged: true, hostRuntime: [`--privileged`], overlayRuntime: [] }))).toEqual({});
});

// A diff in the contract's own ask shape: absent means leave it, `null` on a cap means back to default. Nothing
// changed sends nothing (and Apply is disabled on it).
test(`sends only what changed, and nothing when nothing did`, () => {
    const initial = formFrom(share());
    expect(askFrom(initial, { ...initial })).toBeUndefined();
    expect(askFrom(initial, { ...initial, memoryGib: 16 })).toEqual({ memoryGib: 16 });
    // Clearing the field is the ask for the default, and it IS a change from a cap that was set.
    expect(askFrom(initial, { ...initial, memoryGib: null })).toEqual({ memoryGib: null });
    expect(askFrom(initial, { ...initial, cpus: null, gpu: true })).toEqual({ cpus: null, gpu: true });
    // A field that was already at the default and stays there says nothing.
    const unbounded = formFrom(share({ cpus: undefined }));
    expect(askFrom(unbounded, { ...unbounded, memoryGib: 8 })).toEqual({ memoryGib: 8 });
});

// Errors show under their own field (fraction or out-of-rails); empty is never a problem, it's the default.
test(`names the field that is outside the rails`, () => {
    const engine = { memoryBytes: 20 * GIB, cpus: 12 };
    const fine = formFrom(share());
    expect(formProblems(fine, engine)).toEqual({});
    expect(formProblems({ ...fine, memoryGib: 2 }, engine)).toEqual({ memory: expect.stringContaining(`At least 4 GiB`) });
    // Into the engine's reserve and past its size alike: the owner's number, never refused.
    expect(formProblems({ ...fine, memoryGib: 18 }, engine)).toEqual({});
    expect(formProblems({ ...fine, memoryGib: 64 }, engine)).toEqual({});
    expect(formProblems({ ...fine, memoryGib: 8.5 }, engine)).toEqual({ memory: `Whole GiB only.` });
    expect(formProblems({ ...fine, cpus: 0 }, engine)).toEqual({ cpus: expect.stringContaining(`At least 1 CPUs`) });
    expect(formProblems({ ...fine, cpus: 16 }, engine)).toEqual({ cpus: expect.stringContaining(`At most 12 CPUs`) });
    // Both at once are both said, each under its own field.
    expect(Object.keys(formProblems({ ...fine, memoryGib: 1, cpus: 99 }, engine))).toEqual([`memory`, `cpus`]);
    // No engine, no CPU ceiling: the contract bounds cores itself, and the form does not guess at a number.
    expect(formProblems({ ...fine, memoryGib: 999, cpus: 999 }, undefined)).toEqual({});
    expect(formProblems({ ...fine, memoryGib: null, cpus: null }, engine)).toEqual({});
});

// Empty is the default; any number passes here (min/max are formProblems' job, advisory only in the browser),
// and not-a-number mid-edit changes nothing.
test(`reads an empty field as the default and leaves a half-typed one alone`, () => {
    expect(capFromField(``)).toBeNull();
    expect(capFromField(`  `)).toBeNull();
    expect(capFromField(`16`)).toBe(16);
    expect(capFromField(`8.5`)).toBe(8.5);
    expect(capFromField(`-1`)).toBe(-1);
    expect(capFromField(`1e`)).toBeUndefined();
});

// Only what was set, in scan order; the resting core count gets no words, a set cap gets the width.
test(`says a sandbox's share as one line, and only the parts somebody set`, () => {
    const row = { slug: `work`, running: true, image: `img` };
    expect(resourcesSummary({ ...row, resources: share({ gpu: true }) })).toBe(`12 GiB · 4 CPUs · privileged · GPU`);
    expect(resourcesSummary({ ...row, resources: share({ cpus: undefined, privileged: false }) })).toBe(`12 GiB`);
    expect(resourcesSummary({ ...row, resources: share({ cpus: 1, privileged: false }) })).toBe(`12 GiB · 1 CPU`);
    // A cap set by hand off the GiB grid keeps its decimal rather than reading as the whole number below it.
    expect(resourcesSummary({ ...row, resources: share({ memoryBytes: 12.5 * GIB, cpus: undefined, privileged: false }) })).toBe(`12.5 GiB`);
    expect(resourcesSummary({ ...row, resources: share({ memoryBytes: undefined, cpus: undefined, privileged: false }) })).toBeUndefined();
    // No share reported: no line, rather than a line claiming defaults nobody read off the container.
    expect(resourcesSummary(row)).toBeUndefined();
    // A share saved for the next restart is a change still waiting, said on the row as well as in the form.
    expect(resourcesSummary({ ...row, resources: share({ saved: { memoryGib: 20 } }) })).toBe(`12 GiB · 4 CPUs · privileged · changes on restart`);
    expect(resourcesSummary({ ...row, resources: share({ desired: { memoryGib: 20, cpus: null, privileged: false, gpu: false } }) })).toBe(
        `12 GiB · 4 CPUs · privileged · changes on restart`,
    );
});

// ic reports the shape a container runs with, whole, and the form reads it as it is: the owner's own ask, where an
// empty cap is the default even though docker enforces a derived number, and a switch the environment demands is not
// the owner's. An older agent reports no shape, and only then is docker's enforced share the reading.
test(`reads the shape ic reports as it is, and falls back to docker's share only without one`, () => {
    const shape = { memoryGib: null, cpus: 4, privileged: false, gpu: false };
    expect(runningShape(share({ shape }))).toEqual(shape);
    expect(runningShape(share())).toEqual(formFrom(share()));
});

test(`compares whole shapes field for field and says one in words`, () => {
    const shape = { memoryGib: 20, cpus: 1, privileged: false, gpu: true };
    expect(sameShape(shape, { ...shape })).toBe(true);
    expect(sameShape(shape, { ...shape, memoryGib: null })).toBe(false);
    expect(sameShape(shape, { ...shape, gpu: false })).toBe(false);
    expect(shapeSummary(shape)).toBe(`20 GiB memory · 1 CPU · not privileged · GPU`);
    expect(shapeSummary({ memoryGib: null, cpus: null, privileged: true, gpu: false })).toBe(`default memory · every CPU · privileged · no GPU`);
});

// (2026-11-05) The swap the sandbox's work may page into: a field only where the machine reported one, at least a GiB,
// its default a quarter of the memory (@intentic/sandbox-run defaultSandboxSwapGib), and a change of it alone is
// the one Apply that restarts nothing.
test(`holds the swap to a whole GiB, defaults it to a quarter of the memory, and tells a swap-only change apart`, () => {
    expect(SWAP_BOUNDS).toEqual({ min: 1 });
    expect([4, 7, 12, 18, 64].map((memoryGib) => defaultSwapGib(memoryGib))).toEqual([1, 2, 3, 4, 4]);
    expect(defaultSwapGib(undefined)).toBeUndefined();
    const reported = { memoryGib: 18, cpus: null, privileged: false, gpu: false, swapGib: null };
    expect(formProblems({ ...reported, swapGib: 0 }, undefined)).toEqual({ swap: expect.stringContaining(`At least 1 GiB`) });
    expect(formProblems({ ...reported, swapGib: 1.5 }, undefined)).toEqual({ swap: expect.any(String) });
    expect(formProblems({ ...reported, swapGib: 6 }, undefined)).toEqual({});
    // An unreported swap reads as the default, so a form from an older machine compares as it always did.
    const { swapGib: _unreported, ...older } = reported;
    expect(sameShape(older, reported)).toBe(true);
    expect(sameShape(reported, { ...reported, swapGib: 4 })).toBe(false);
    // The memory, the CPUs and the swap change in the running sandbox; a switch, or nothing at all, restarts it.
    expect(liveOnly(reported, { ...reported, swapGib: 4 })).toBe(true);
    expect(liveOnly(reported, { ...reported, swapGib: 4, memoryGib: 20 })).toBe(true);
    expect(liveOnly(reported, { ...reported, cpus: 4 })).toBe(true);
    expect(liveOnly(reported, { ...reported, memoryGib: 20, gpu: true })).toBe(false);
    expect(liveOnly(reported, { ...reported, privileged: true })).toBe(false);
    expect(liveOnly(reported, reported)).toBe(false);
    // Said only when the owner asked for one: the default is the resting state.
    expect(shapeSummary({ ...reported, swapGib: 4 })).toBe(`18 GiB memory · every CPU · not privileged · no GPU · 4 GiB swap`);
    expect(shapeSummary(reported)).toBe(`18 GiB memory · every CPU · not privileged · no GPU`);
});
