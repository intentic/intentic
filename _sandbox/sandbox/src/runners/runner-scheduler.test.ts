import { credentialsTravel, runnerSlots } from "./runner-scheduler.js";

// The two facts every placement starts from. Which machine wins is fleet-advice.test.ts and child-placement.test.ts.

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

// A runner only spends the origin's providers for the Claude Code runtime family; every other runtime reads its own
// login from the machine it runs on, which a fresh runner lacks.
test("only the Claude Code runtime family's sign-in travels", () => {
    expect(credentialsTravel("claude", "native")).toBe(true);
    expect(credentialsTravel("codex", "claude-code")).toBe(true);
    expect(credentialsTravel("endpoint/local", "native")).toBe(true);
    // Native Codex, Cursor and Gemini each authenticate from a CLI's own home on the box running them.
    expect(credentialsTravel("codex", "native")).toBe(false);
    expect(credentialsTravel("cursor", "native")).toBe(false);
    expect(credentialsTravel("gemini", "claude-code")).toBe(false);
});
