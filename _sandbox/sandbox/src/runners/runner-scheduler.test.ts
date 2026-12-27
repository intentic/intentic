import { runnerSlots } from "./runner-scheduler.js";

// What every placement starts from. Which machine wins is fleet-advice.test.ts and child-placement.test.ts.

test.each([
    // Cores minus 2: the reserve covers the daemon and whoever else uses that machine.
    [8, 64_000, 6],
    // Memory wins when it's the tighter constraint: 3 GiB is 4 agents at the 768 MiB each one holds here.
    [16, 3_072, 4],
    [16, 3_071, 3],
    // Floors at 1 and caps at 16: more parallelism past that stops paying off.
    [1, 1_024, 1],
    [64, 256_000, 16],
])("%d cores and %d MiB hold %d agents", (cpus, memoryMb, slots) => {
    expect(runnerSlots({ cpus, memoryMb, freeDiskMb: 0, load: 0 })).toBe(slots);
});
