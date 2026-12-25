import { priorityOf, raisedScore, shellPrefix } from "./workload-class.js";

// The order is the contract: what the kernel takes first when the sandbox runs out, read off the class each spawner names.

test("the OOM killer takes a build first, then commands and installs, services and panels, and an agent last, its deepest child before it", () => {
    const score = (workload: Parameters<typeof priorityOf>[0]): number => priorityOf(workload).oomScoreAdj;
    const agents = [-1, 0, 1, 2, 3, 10].map((spawnDepth) => score({ class: "agentRuntime", spawnDepth }));
    // However deep a spawn goes, its runtime stays below a restartable service.
    expect(agents).toEqual([100, 100, 200, 300, 400, 400]);
    expect((["panel", "service", "install", "command", "toolchain"] as const).map((kind) => score({ class: kind }))).toEqual([500, 500, 600, 600, 800]);
});

test("a score is only ever raised, so a process that ranked itself higher keeps its own", () => {
    expect([raisedScore(0, 300), raisedScore(300, 300), raisedScore(700, 300)]).toEqual([300, undefined, undefined]);
});

test("the shell prefix renders the same class, and ends choom's own options", () => {
    expect(shellPrefix({ class: "command" })).toBe("nice -n 19 ionice -c 2 -n 7 choom -n 600 -- ");
    expect(shellPrefix({ class: "service" })).toBe("nice -n 10 choom -n 500 -- ");
});
