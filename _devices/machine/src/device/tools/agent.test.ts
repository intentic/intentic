import { agentArgv, runStop } from "./agent.js";

// The moment is the one the card computed from the booked work; without one, nothing is paused.
test("update-pause carries the moment the pause ends, and refuses without one", () => {
    expect(agentArgv({ op: "update-pause", until: 1_764_313_200_000 })).toEqual(["power", "pause-updates", "--until", "1764313200000"]);
    expect(() => agentArgv({ op: "update-pause" })).toThrow("nothing was changed");
    expect(agentArgv({ op: "before-sign-in" })).toEqual(["before-sign-in", "on"]);
});

// The size is the one the owner approved on the card, never one this agent works out again; without one, nothing runs.
test("wsl-memory carries the size approved and why, and refuses without a size", () => {
    expect(agentArgv({ op: "wsl-memory", memoryGb: 15 }, () => "Windows was short")).toEqual(["wsl-memory", "apply", "--gb", "15", "--why", "Windows was short"]);
    expect(() => agentArgv({ op: "wsl-memory" })).toThrow("nothing was changed");
    expect(agentArgv({ op: "power-stay-on", memoryGb: 15 })).toEqual(["power", "stay-on"]);
});

/* A RUN THAT STOPPED IS A REFUSAL, not the settled sentence (2026-10-21: "Update finished" over an EPERM). */
test("the run's stop is read from its lines, with its problem and fix, and a run without one has none", () => {
    expect(runStop(["intentic:   100% of 46 MB", "intentic: Checked against the release's signed SHA256SUMS."])).toBeUndefined();
    expect(
        runStop([
            "intentic: Checked against the release's signed SHA256SUMS.",
            "error: EPERM: operation not permitted, rename 'C:\\a\\intentic-launch.exe' -> 'C:\\a\\intentic-launch.exe.previous'",
        ]),
    ).toBe("EPERM: operation not permitted, rename 'C:\\a\\intentic-launch.exe' -> 'C:\\a\\intentic-launch.exe.previous'");
    expect(runStop(["error: The agent was not updated.", "   problem: the download failed", "   fix:     intentic-machine upgrade", "agent started"])).toBe(
        "The agent was not updated.\n   problem: the download failed\n   fix:     intentic-machine upgrade",
    );
});
