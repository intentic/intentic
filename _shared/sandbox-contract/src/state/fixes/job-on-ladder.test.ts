import { jobOnLadder } from "./job-on-ladder.js";

test("a job is on the ladder only while it is served, its extension is on and a setup holds it", () => {
    const roles = [
        { id: "forge-fix", enabled: true, on: "high" },
        { id: "pipeline-fix", enabled: true },
        { id: "product-health-fix", enabled: false, on: "high" },
    ];
    expect(jobOnLadder(roles, "forge-fix")).toBe(true);
    // Not assigned: it waits for a press.
    expect(jobOnLadder(roles, "pipeline-fix")).toBe(false);
    expect(jobOnLadder(roles, "product-health-fix")).toBe(false);
    expect(jobOnLadder(roles, "nobody-declares-it")).toBe(false);
});
