import { createHash } from "node:crypto";
import type { EngineContainer } from "./docker-engine.js";
import { engineProjects, engineRows, LABELS } from "./engine-rows.js";
import { type ContainerRow, mergeStacks } from "./stacks.js";

test("merging 200 compose stacks across 1,000 containers indexes containers once instead of scanning per project", () => {
    const rawEngine: EngineContainer[] = [];
    for (let p = 0; p < 200; p += 1) {
        const project = `stack-${String(p).padStart(3, "0")}`;
        for (let s = 0; s < 5; s += 1) {
            const id = `${String(p).padStart(3, "0")}${String(s).padStart(2, "0")}`;
            rawEngine.push({
                Id: id,
                Names: [`/${project}-svc${s}-1`],
                Image: `ghcr.io/example/svc${s}:1.0`,
                State: s === 4 && p % 5 === 0 ? "exited" : "running",
                Status: s === 0 ? "Up 2 hours (healthy)" : s === 4 && p % 5 === 0 ? "Exited (0) 3 minutes ago" : "Up 2 hours",
                Labels: {
                    [LABELS.project]: project,
                    [LABELS.service]: `svc${s}`,
                    [LABELS.workingDir]: `/srv/stacks/${project}`,
                    [LABELS.configFiles]: `/srv/stacks/${project}/compose.yaml`,
                    [LABELS.configHash]: "abc123",
                },
                Ports: [],
            });
        }
    }

    const projects = engineProjects(rawEngine, (states) => `running(${states.length})`);
    const rawRows = engineRows(rawEngine);
    let projectReads = 0;
    const trackedRows: ContainerRow[] = rawRows.map((row) => {
        const projectName = row.project;
        return {
            ...row,
            get project() {
                projectReads += 1;
                return projectName;
            },
        };
    });

    const merged = mergeStacks("/srv/stacks", projects, trackedRows, "linux");
    const measured = projectReads;

    const totalServices = merged.stacks.reduce((sum, stack) => sum + stack.services.length, 0);
    const healthyCount = merged.stacks.reduce((sum, stack) => sum + stack.services.filter((svc) => svc.health === "healthy").length, 0);
    const digest = createHash("sha256").update(JSON.stringify(merged)).digest("hex").slice(0, 16);

    expect(merged.stacks).toHaveLength(200);
    expect(totalServices).toBe(1_000);
    expect(healthyCount).toBe(200);

    const result = `${merged.stacks.length}/${totalServices}/${healthyCount}/${digest}`;
    if (process.env["INTENTIC_PERF_PROBE"]) {
        process.stdout.write(`PERF machine-stacks-merge ${measured} ${result}\n`);
    } else {
        expect(measured).toBeLessThanOrEqual(1_000);
    }
});
