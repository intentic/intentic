import { mkdtempSync, readdirSync, readFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stubEnv } from "@intentic/testing/bun";
import { unstubbed } from "@intentic/testing";
import { ciFailureEvidence } from "./ci-fix.js";
import type { PipelinesDaemon } from "./daemon.js";
import { ciLogsRoot, keepJobLog, keptJobLog } from "./job-logs.js";

// A failed job's whole log is kept where its fix agent can read it, under a name a person reads, and a repository keeps
// only its newest runs' logs.

test("a job's whole log is kept under the run, named for the job, and read back; a refusal note, an empty log or none at all reads as nothing kept", async () => {
    const root = mkdtempSync(join(tmpdir(), "ci-logs-"));
    const job = { repo: "acme/web", runId: 41, jobId: 410, name: "verify-clocks (Pacific/Niue)" };
    expect(await keptJobLog(root, job)).toBeUndefined();
    const log = `${"(pass) x\n".repeat(1000)}FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n`;
    const path = await keepJobLog(root, job, log);
    expect(path).toBe(join(root, "acme-web", "41", "410-verify-clocks-Pacific-Niue.log"));
    expect(readFileSync(path ?? "", "utf8")).toBe(log);
    expect(await keptJobLog(root, job)).toBe(log);
    await keepJobLog(root, job, "(log unavailable: 404)");
    expect(await keptJobLog(root, job)).toBeUndefined();
    expect(await keepJobLog(root, { ...job, jobId: 420 }, "")).toBeUndefined();
});

test("a repository keeps its newest twelve runs' logs and drops the rest", async () => {
    const root = mkdtempSync(join(tmpdir(), "ci-logs-"));
    for (let run = 1; run <= 14; run += 1) {
        await keepJobLog(root, { repo: "web", runId: run, jobId: run * 10, name: "verify" }, `run ${run}`);
        // Each run older than the next, whatever the clock's resolution.
        const at = new Date(Date.UTC(2026, 9, 1, 0, run));
        utimesSync(join(root, "web", String(run)), at, at);
    }
    await keepJobLog(root, { repo: "web", runId: 15, jobId: 150, name: "verify" }, "run 15");
    const kept = readdirSync(join(root, "web"))
        .map(Number)
        .toSorted((a, b) => a - b);
    expect(kept).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
});

// The press this exists for: main's fixer had read run 61's log and kept it, then handed the failure back, and the
// owner's Fix downloaded the same 4 MB again before any agent existed.
test("a Fix's evidence reads a log an earlier read kept, and asks the forge only for the job list", async () => {
    stubEnv("TMPDIR", mkdtempSync(join(tmpdir(), "ci-tmp-")));
    await keepJobLog(ciLogsRoot(), { repo: "web", runId: 61, jobId: 610, name: "verify" }, "FAIL src/kept.test.ts > adds");
    const daemon = unstubbed<PipelinesDaemon>("daemon", {
        failedSteps: async () => [{ job: "verify", id: 610 }],
        jobLog: async () => expect.unreachable("the kept log was not read"),
    });
    const evidence = await ciFailureEvidence(
        { daemon, logger: { info: () => {}, warn: () => {} }, logsRoot: ciLogsRoot() },
        { repo: "web", host: "github", project: "acme/web", branches: ["main"], named: true, concluded: [] },
        61,
    );
    expect(evidence.logs).toContain("src/kept.test.ts");
});
