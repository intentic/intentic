#!/usr/bin/env node
// Re-execute a deterministic sample of a run's Turbo hits without any cache reads or remote access: a task that fails now
// was replayed from a cache entry it no longer earns.
//
//   node cache-audit.mjs <runs-directory>
//
// Markdown for the job's summary on stdout; exit 1 when a sampled task failed.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { newestSummary } from "./failure-units.mjs";

/** `count` of the hits in `summary`, the same ones for a run and attempt whatever order the summary lists them in. */
export const sampledTurboHits = (summary, count, runId = "local", attempt = "1") => {
    const rank = (task) => createHash("sha256").update(`${runId}:${attempt}:${task.taskId}`).digest("hex");
    return (summary?.tasks ?? [])
        .filter((task) => task.cache?.status === "HIT")
        .toSorted((a, b) => rank(a).localeCompare(rank(b)))
        .slice(0, count);
};

const main = ([runs]) => {
    if (runs === undefined) {
        throw new Error("Usage: cache-audit.mjs <runs-directory>");
    }
    const title = "### Turbo cache-hit audit\n\n";
    const summary = newestSummary(runs, Number(process.env.CACHE_RUN_STARTED ?? 0));
    if (summary === undefined) {
        // A run with nothing to do writes no summary, and then there is no hit to audit: never fail a passing gate on it.
        return `${title}No Turbo summary was written for this run; nothing audited.\n\n`;
    }
    const bin = join(process.cwd(), "node_modules", ".bin", "turbo");
    if (!existsSync(bin)) {
        throw new Error("Turbo is not installed");
    }
    const sampled = sampledTurboHits(
        JSON.parse(readFileSync(summary, "utf8")),
        Number(process.env.TURBO_CACHE_AUDIT ?? 1),
        process.env.GITHUB_RUN_ID,
        process.env.GITHUB_RUN_ATTEMPT,
    );
    const failed = sampled.filter((task) => {
        process.stderr.write(`cache audit: re-executing ${task.taskId} without cache reads or remote access\n`);
        // stdout goes to the job summary (verify.yml redirects it), so the task's own output goes to the log on stderr.
        const result = spawnSync(bin, ["run", task.task, "--only", `--filter=${task.package}`, "--cache=local:w,remote:"], { stdio: ["ignore", 2, 2] });
        if (result.error !== undefined) {
            throw result.error;
        }
        return result.status !== 0;
    });
    if (failed.length > 0) {
        process.exitCode = 1;
    }
    return `${title}${sampled.length} cached result(s) re-executed without cache reads or remote access; ${failed.length} failed.\n\n`;
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.stdout.write(main(process.argv.slice(2)));
}
