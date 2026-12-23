#!/usr/bin/env node
// Leaves in a turbo cache directory only what the run just measured, before a hosted verify lane saves it (verify.yml).
// Each run starts from the last one's save and adds what it built, so without this the save grows by every commit's
// output until GitHub's 10 GB for the whole repository evicts something that was still in use.
//
//   node turbo-cache-prune.mjs <turbo-cache-dir> <turbo-summary.json|runs-directory>
//
// Under Actions it also writes the output `new=true` when the run executed anything: a run that replayed every task has
// nothing the last save lacks, and saving it again only pushes something older out.
import { appendFileSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { summaryAt } from "./cache-report.mjs";

// `<hash>.tar.zst`, `<hash>-meta.json` and `<hash>-manifest.json` are one task's entry.
const ENTRY = /^([0-9a-f]{16})(?:\.tar(?:\.zst)?|-meta\.json|-manifest\.json)$/u;

/** The names in `names` that belong to no task of `summary`. Anything not shaped like an entry is left alone. */
export const staleEntries = (names, summary) => {
    const used = new Set((summary?.tasks ?? []).map(({ hash }) => hash));
    return names.filter((name) => {
        const hash = ENTRY.exec(name)?.[1];
        return hash !== undefined && !used.has(hash);
    });
};

/** Whether the run executed a task rather than replaying all of them. */
export const executedAny = (summary) => (summary?.tasks ?? []).some(({ cache }) => cache?.status !== "HIT");

const main = ([cacheDir, runs]) => {
    if (cacheDir === undefined || runs === undefined) {
        throw new Error("Usage: turbo-cache-prune.mjs <turbo-cache-dir> <turbo-summary.json|runs-directory>");
    }
    const path = summaryAt(runs, Number(process.env.CACHE_RUN_STARTED ?? 0));
    // Without a summary nothing says what was used, and an empty answer would throw the whole cache away.
    if (path === undefined) {
        return "turbo cache: this run wrote no summary, so nothing is dropped\n";
    }
    const summary = JSON.parse(readFileSync(path, "utf8"));
    if (process.env.GITHUB_OUTPUT && executedAny(summary)) {
        appendFileSync(process.env.GITHUB_OUTPUT, "new=true\n");
    }
    const names = readdirSync(cacheDir);
    const stale = staleEntries(names, summary);
    let bytes = 0;
    for (const name of stale) {
        bytes += statSync(join(cacheDir, name)).size;
        rmSync(join(cacheDir, name), { force: true });
    }
    return `turbo cache: ${String(names.length - stale.length)} files kept, ${String(stale.length)} from earlier commits dropped (${(bytes / 1024 ** 2).toFixed(1)} MiB)\n`;
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.stdout.write(main(process.argv.slice(2)));
}
