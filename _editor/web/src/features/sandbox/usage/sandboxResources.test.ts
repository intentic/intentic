import { localSandboxMemory } from "@intentic/sandbox-run";
import type { DeviceSandboxResources } from "@intentic/ui/device";
import {
    askFrom,
    defaultMemoryGib,
    defaultSwapGib,
    engineMemoryGib,
    formFrom,
    formProblems,
    gpuDropped,
    locksOf,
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

// ic reports the shape a container runs with, whole, and the form reads it as it is: the owner's own ask, where an
// empty cap is the default even though docker enforces a derived number, and a switch the environment demands is not
// the owner's. An older agent reports no shape, and only then is docker's enforced share the reading.
test(`reads the shape ic reports as it is, and falls back to docker's share only without one`, () => {
    const shape = { memoryGib: null, cpus: 4, privileged: false, gpu: false };
    expect(runningShape(share({ shape }))).toEqual(shape);
    expect(runningShape(share())).toEqual(formFrom(share()));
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
