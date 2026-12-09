import type { DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { fleetFrom } from "./sandboxes.js";
import { liveNow, restartedInstead } from "./shape-now.js";

// The machine agent says "nothing was restarted" exactly when ic applies the change live: only the memory, the CPUs or the
// swap differ from what runs, once the fields are laid over what is saved for the next restart.

const FULL = { memoryGib: 18, cpus: null, privileged: false, gpu: false, swapGib: null };

// One row as `ic sandbox list --json` prints it (its text, as the agent receives it), read the way the agent reads every
// listing. `runs` is the shape the container runs with, `saved` the one saved for its next restart.
const listed = (running: boolean, runs: object = FULL, saved?: object): DeviceSandbox => {
    const desired = saved === undefined ? "" : `,"desired":${JSON.stringify(saved)}`;
    const line = `[{"slug":"work","container":"intentic-sandbox-work","running":${running},"image":"img:1","resources":{"privileged":false,"gpu":false,"hostRuntime":[],"overlayRuntime":[],"shape":${JSON.stringify(runs)}${desired}}}]`;
    const [read] = fleetFrom(line);
    if (read === undefined) {
        throw new Error("the listing did not read");
    }
    return read;
};

test("the swap, the memory and the CPUs, alone or together, named alone or in a whole shape, are changes without a restart", () => {
    expect(liveNow(listed(true), { swapGib: 4 })).toBe(true);
    expect(liveNow(listed(true), { ...FULL, swapGib: 2 })).toBe(true);
    expect(liveNow(listed(true), { memoryGib: 12 })).toBe(true);
    expect(liveNow(listed(true), { cpus: 4 })).toBe(true);
    expect(liveNow(listed(true), { ...FULL, memoryGib: 24, cpus: 8, swapGib: 4 })).toBe(true);
    // Back to the default memory is a change of the cap too.
    expect(liveNow(listed(true), { memoryGib: null })).toBe(true);
});

test("a switch, or nothing at all, is the restart it always was", () => {
    expect(liveNow(listed(true), { swapGib: null })).toBe(false);
    expect(liveNow(listed(true), { memoryGib: 20, gpu: true })).toBe(false);
    expect(liveNow(listed(true), { ...FULL, cpus: 4, privileged: true })).toBe(false);
    // A stopped sandbox is started onto it: a restart.
    expect(liveNow(listed(false), { swapGib: 4 })).toBe(false);
    // A shape saved for the next restart that moves a switch rides on any restart, so it is not a live change.
    expect(liveNow(listed(true, FULL, { ...FULL, gpu: true }), { swapGib: 4 })).toBe(false);
    // One that moves the memory is laid under the fields, and goes live with them.
    expect(liveNow(listed(true, FULL, { ...FULL, memoryGib: 20 }), { swapGib: 4 })).toBe(true);
    // An ic older than the swap reports none: it restarts for any change, and is not said to do otherwise.
    const { swapGib: _unreported, ...older } = FULL;
    expect(liveNow(listed(true, older), { swapGib: 4 })).toBe(false);
});

test("ic saying it restarted instead wins over the prediction", () => {
    expect(restartedInstead("intentic: work cannot take its new shape while it runs (it uses 11 GiB now, too close to the 12 GiB it would have), so it is restarted onto it instead, which takes about a minute.")).toBe(true);
    expect(restartedInstead("work now runs with memory 24g, cpus 8, privileged off, gpus off, swap 4g, at once and with no restart.")).toBe(false);
});
