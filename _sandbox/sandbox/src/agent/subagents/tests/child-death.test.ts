import { killCauseOf, killNote, runtimeKilled } from "../child-death.js";

test.each([
    ["Claude Code process exited with code 137", true],
    ["Claude Code process exited with code 143\nstderr: …", true],
    ["Claude Code process terminated by signal SIGKILL", true],
    ["Claude Code process exited with code 1", false],
    ["Claude Code process exited with code 1370", false],
    ["Claude Code process terminated by signal SIGINT", false],
    // Each loop whose process the daemon starts (child-output.ts endedBy), and OpenCode's and Pi's own forms.
    ["Codex app-server exited (SIGKILL): connection closed", true],
    ["The agent exited (137)", true],
    ["Pi exited mid-turn (SIGTERM)", true],
    ["OpenCode's server exited (code 137). It said: listening", true],
    ["The agent exited (1). stderr: killed 137 rows", false],
    ["Muse Code exited (SIGINT)", false],
    ["API Error: 500 Internal server error", false],
])("whether %j is a runtime killed under its child: %p", (failure, killed) => {
    expect(runtimeKilled(failure)).toBe(killed);
});

test.each([
    ["the OOM killer moved during the turn", { oomKills: 4, shortRecently: false }, 3, "memory"],
    // earlyoom and the host's own killer act from userspace, so the counter never moves.
    ["the sampler saw the box short", { oomKills: 3, shortRecently: true }, 3, "memory"],
    ["neither", { oomKills: 3, shortRecently: false }, 3, "outside"],
    // No count at the start (no cgroup then) cannot prove the killer moved.
    ["no count to compare with", { oomKills: 9, shortRecently: false }, undefined, "outside"],
] as const)("a killed runtime's cause where %s", (_what, after, before, cause) => {
    expect(killCauseOf(after, before)).toBe(cause);
});

// (2026-11-05) A child memory killed is held for the memory release, which sends it again by itself: its parent sending it
// the same work meanwhile would run it twice, and one whose own process grew would grow again.
test("a parent is told to send a killed child on only where nothing brings it back and it was not the cause", () => {
    const own = { at: 1, killer: "netd-guard", pid: 4242, comm: "cargo", owner: "sub-a", jobId: "job-7" } as const;
    const invites = (note: string): boolean => note.includes("`send` it a message and it carries on");
    expect(invites(killNote("memory", "SIGKILL"))).toBe(true);
    expect(invites(killNote("outside", "SIGKILL", undefined, true))).toBe(true);
    expect(invites(killNote("memory", "SIGKILL", undefined, true))).toBe(false);
    expect(invites(killNote("memory", "SIGKILL", own, true))).toBe(false);
});
