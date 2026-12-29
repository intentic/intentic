import { runnerSlots } from "./runner-scheduler.js";

// What every placement starts from. Which machine wins is fleet-advice.test.ts and child-placement.test.ts.

test.each([
    // Two LLM-waiting turns per usable core beyond the 2-core reserve (heavy builds/tests are queued separately).
    [8, 64_000, 12],
    // Memory wins when it's the tighter constraint: 3 GiB is 4 agents at the 768 MiB each one holds here.
    [16, 3_072, 4],
    [16, 3_071, 3],
    // Floors at 1 and caps at 24.
    [1, 1_024, 1],
    [2, 32_000, 1],
    [4, 32_000, 4],
    [64, 256_000, 24],
])("%d cores and %d MiB hold %d agents", (cpus, memoryMb, slots) => {
    expect(runnerSlots({ cpus, memoryMb, freeDiskMb: 0, load: 0 })).toBe(slots);
});
