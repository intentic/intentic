import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { WORKLOAD_ENV } from "../../seams/workload-stamp.js";
import { createResourceBudget } from "../../workload/resource-budget.js";
import { createLiveMetrics } from "./live-metrics.js";

// Reads this machine's real procfs, which only Linux has.
test.skipIf(process.platform !== "linux")("a process stamped with a conversation is found under it, with the memory it holds", async () => {
    const owner = `metrics-probe-${process.pid}`;
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { env: { ...process.env, [WORKLOAD_ENV]: owner }, stdio: "ignore" });
    try {
        await once(child, "spawn");
        const { sessions } = await createLiveMetrics({ workspaceRoot: tmpdir(), budget: createResourceBudget({ sampleMs: 0 }) }).read();
        expect(sessions[owner]?.processes).toBe(1);
        expect(sessions[owner]?.rssBytes).toBeGreaterThan(0);
    } finally {
        child.kill("SIGKILL");
    }
});
