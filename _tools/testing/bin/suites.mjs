#!/usr/bin/env node
// A package's test script: `suites [--watch] [filter...]`. Two `bun test` runs, since a run has one budget and the
// two kinds cannot share it: unit suites get a hang detector, `*.integration.test.*` and `*.e2e.test.*` get the
// machine's time. Both read the package's own bunfig.toml (preload, ignore patterns) from the working directory.
// `*.eval.test.*` files spend real model allowance: neither run sees them, and only `suites --manual <filter>` runs them.
import { execFileSync, spawn } from "node:child_process";
import { accessSync, constants, existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeRunTmp, removeRunTmp, tmpEnv } from "../src/suites/run-tmp.ts";
import { inShard, shardOf } from "../src/suites/shard.ts";
import { makeThrowawayHome, removeThrowawayHome } from "../src/throwaway-home.ts";
import { timingArgs } from "../src/timings.ts";
import { INTEGRATION_MARKERS, INTEGRATION_NAME, MANUAL_MARKERS, MANUAL_NAME, STOOD_DOWN_FILE, SUITE_TIMEOUTS } from "../../constants/src/test-suites.mjs";
import { junitFile, SOURCE_CONDITION } from "../../scripts/verify/failure-units.mjs";
import { staleDist } from "../../scripts/build/dist-staleness.mjs";
import { rebuildNote, rebuildStale } from "../../scripts/build/dist-rebuild.mjs";
import { explainExit, watchProgress } from "../../scripts/lib/bun-progress.mjs";
import { ceilingBytes, formatGiB, formatSize, processTree, watchMemory } from "../../scripts/lib/memory-ceiling.mjs";
import { acquireAtLeast, poolOf, SLOT_BYTES } from "../../scripts/lib/test-memory-pool.mjs";
import { leastSlots, maxWorkers, slotsPerWorker, standaloneWorkers, wantedWorkers, workersForSlots } from "../../scripts/verify/test-workers.mjs";

// Unit: purely a hang detector, since nothing in a unit suite waits on anything. Integration: real work on a shared
// machine, room for two 30s waitFor SETTLES.
const { unit: UNIT_TIMEOUT_MS, integration: INTEGRATION_TIMEOUT_MS, eval: MANUAL_TIMEOUT_MS } = SUITE_TIMEOUTS;

// The kind is in the file name; `bun test` matches a positional filter against the path, so these select the second
// run and the ignore globs exclude it from the first.
const INTEGRATION_FILTERS = INTEGRATION_MARKERS.map((marker) => `.${marker}.test.`);
const INTEGRATION_GLOBS = INTEGRATION_MARKERS.map((marker) => `**/*.${marker}.test.*`);
// Manual suites are left out of every run unless `--manual` asks for them by name.
const MANUAL_GLOBS = MANUAL_MARKERS.map((marker) => `**/*.${marker}.test.*`);

// Worker count per run, decided as each run starts. `TEST_WORKERS` set by the caller wins: it is how a repo-wide fan-out
// bounds memory (test-workers.mjs sizes it to the cgroup). On a CI host with a test memory pool (TEST_SLOTS_DIR,
// ../../scripts/lib/test-memory-pool.mjs) the run takes slots for the workers its file count is worth, so a big suite
// spreads out when the host is quiet; when it is not, a big one waits up to TEST_SLOTS_WAIT for half its workers'
// worth, then runs with what it holds. Anywhere else a lone run sizes itself to the box, since one worker per core on
// the web package is 2 GiB a core.
const GIB = 1024 ** 3;
// `--worker-gib=N` in a package's test script: what one of ITS workers holds at its peak, which is what a worker costs
// the pool. One GiB unless the package says otherwise; the web and the daemon say otherwise (their package.json).
const WORKER_GIB = /^--worker-gib=(\d+(?:\.\d+)?)$/u;
const pool = poolOf();

const sized = async (files) => {
    const own = process.env.TEST_WORKERS;
    if (own !== undefined && own !== "") {
        return { workers: own, release: () => {} };
    }
    if (pool === undefined) {
        return { workers: String(standaloneWorkers()), release: () => {} };
    }
    const wanted = wantedWorkers(files, maxWorkers());
    const perWorker = slotsPerWorker(workerGib * GIB, SLOT_BYTES);
    const held = await acquireAtLeast(pool, wanted * perWorker, leastSlots(wanted, perWorker));
    const workers = workersForSlots(held.slots, perWorker, wanted);
    const waited = held.waitedMs > 0 ? `, after waiting ${String(Math.round(held.waitedMs / 1000))} s for room` : "";
    const band = pool.gate ? "" : pool.reserved > 0 ? ` (${String(pool.reserved)} kept for the gates)` : "";
    process.stderr.write(
        `suites: ${String(workers)} worker${workers === 1 ? "" : "s"} for ${String(files)} files (${String(wanted)} wanted), holding ${String(held.slots)} of the host's ${String(pool.total)} GiB test pool${band}${waited}\n`,
    );
    return { workers: String(workers), release: held.release };
};

// WHAT NO RUN EVER DISCOVERS: build output and installs, whatever the package's bunfig says. On 2026-09-26 a CI
// runner's leftover `deploy/` (a pruned production copy of the api, gitignored, kept by a workspace that outlives
// the commit) put dozens of test files into verify-platform whose imports a --prod tree cannot resolve. The api's
// bunfig already ignored `**/deploy/**`, and it did not help: a `--path-ignore-patterns` on the command line
// REPLACES bunfig's `pathIgnorePatterns` rather than adding to it, and the unit run passes the integration globs
// there. So every run is handed the whole list: this fixed one, the package's own bunfig patterns, and every
// directory git ignores under the package (one `git ls-files --directory` call, a few milliseconds), which covers
// output nobody thought to name here.
const BUILD_OUTPUT_GLOBS = ["**/node_modules/**", "**/dist/**", "**/deploy/**", "**/.cache/**", "**/.turbo/**", "**/out-tsc/**"];

const bunfigIgnores = () => {
    if (!existsSync("bunfig.toml")) {
        return [];
    }
    const list = /^\s*pathIgnorePatterns\s*=\s*\[([^\]]*)\]/mu.exec(readFileSync("bunfig.toml", "utf8"))?.[1] ?? "";
    return [...list.matchAll(/"([^"]*)"|'([^']*)'/gu)].map((match) => match[1] ?? match[2]);
};

const gitIgnoredDirs = () => {
    try {
        const listed = execFileSync("git", ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--", "."], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            maxBuffer: 16 * 1024 * 1024,
        });
        return listed
            .split("\0")
            .filter((path) => path.endsWith("/"))
            .map((dir) => `${dir}**`);
    } catch {
        // allow(silent-catch): no git or no repository (an unpacked tarball) leaves the fixed list and the bunfig's own patterns
        return [];
    }
};

// The bun the runs use: the nearest node_modules/.bin/bun from the package up, its own pin and then the workspace
// root's (the lockfile's), the order `pnpm test` puts them first on PATH in. PATH's bun is only for a tree without one.
// A bare `suites` or `node_modules/.bin/suites` otherwise ran whatever bun the shell had: a sandbox image's 1.4.3, older
// than the lockfile's 1.4.5, failed every DOM suite in jsdom's EventTarget (2026-12). Windows keeps PATH's: pnpm's
// extensionless shim there is a shell script, which it cannot start.
const installedBun = () => {
    if (process.platform === "win32") {
        return "bun";
    }
    for (let dir = process.cwd(); ; dir = dirname(dir)) {
        const bin = join(dir, "node_modules", ".bin", "bun");
        try {
            accessSync(bin, constants.X_OK);
            return bin;
        } catch {
            // allow(silent-catch): no executable bun installed at this level; the next one up, or PATH's
        }
        if (dirname(dir) === dir) {
            return "bun";
        }
    }
};
const BUN = installedBun();

const IGNORES = [...new Set([...BUILD_OUTPUT_GLOBS, ...bunfigIgnores(), ...gitIgnoredDirs()])];
const ignoreArgs = (globs) => globs.flatMap((glob) => ["--path-ignore-patterns", glob]);

const args = process.argv.slice(2);
// Asked how it works, it says so instead of handing `--help` to bun, which ran the package's whole suite.
if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(
        [
            "usage: suites [--watch] [--unit] [--worker-gib=N] [bun test flags] [filter...]",
            "       suites --manual <filter...>   runs only the *.eval.test.* files the filters name (they spend real model allowance)",
            "",
            "Runs this package's tests with bun: unit files under a hang detector, *.integration.test.* and *.e2e.test.*",
            "in a second run with the machine's time. Run it from the package's own directory (it reads that bunfig.toml).",
            "A filter is any part of a test file's path: `suites src/agent/foo.test.ts` or `suites foo`.",
            "--unit runs the unit files alone, as a lane on a host the integration suites were not written for does.",
            "SUITES_SHARD=2/3 runs the second of three parts of a whole run (no filter), as CI's test lanes do; each file is in one part.",
            "",
        ].join("\n"),
    );
    process.exit(0);
}
const watch = args.includes("--watch");
// The unit run alone: CI's Windows lane, whose host carries none of what the integration suites stand up.
const unitOnly = args.includes("--unit");
const manual = args.includes("--manual");
const workerGib = Number(args.map((arg) => WORKER_GIB.exec(arg)?.[1]).find((gib) => gib !== undefined) ?? 1);
const flags = args.filter((arg) => !["--watch", "--unit", "--manual", "--"].includes(arg) && arg.startsWith("-") && !WORKER_GIB.test(arg));
// bun matches a positional filter as a substring of the file's path, which it spells without a leading "./".
const filters = args.filter((arg) => !arg.startsWith("-")).map((arg) => arg.replace(/^\.\//u, ""));
// A path in forward slashes on Windows, where globSync answers `src\a.test.ts` and a filter typed `src/a.test.ts` matched
// nothing; elsewhere a backslash is an ordinary character of a name.
const slashed = (path) => (process.platform === "win32" ? path.replaceAll("\\", "/") : path);

// bun ORs positional filters, so a path filter beside the integration markers would still run every integration
// file; with filters, the files are chosen here and each run is handed only its own kind, as explicit paths.
const TEST_FILES = "**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}";
// One part of a whole run (SUITES_SHARD, ../src/suites/shard.ts). A filter names its files itself, so it is never cut
// down: the gate re-runs a failed file by name on the runner whose part it was (quarantine.mjs).
const shard = shardOf(process.env.SUITES_SHARD);
const chosen = (() => {
    if (watch || (filters.length === 0 && shard === undefined)) {
        return undefined;
    }
    const wanted = filters.map((filter) => slashed(filter).replace(/^\.\//u, ""));
    const discovered = globSync(TEST_FILES, { exclude: IGNORES });
    const files =
        filters.length === 0
            ? discovered.filter((file) => inShard(slashed(file), shard))
            : discovered.filter((file) => wanted.some((filter) => slashed(file).includes(filter)));
    if (filters.length === 0) {
        process.stderr.write(`suites: part ${String(shard.index)} of ${String(shard.count)}: ${String(files.length)} of ${String(discovered.length)} test files\n`);
    } else if (files.length === 0) {
        process.stderr.write(`suites: no test file's path contains ${filters.map((filter) => `"${filter}"`).join(" or ")}\n`);
        process.exit(1);
    }
    const paths = (integration) =>
        files.filter((file) => !MANUAL_NAME.test(file) && INTEGRATION_NAME.test(file) === integration).map((file) => `./${file}`);
    const manualPaths = files.filter((file) => MANUAL_NAME.test(file)).map((file) => `./${file}`);
    if (!manual && filters.length > 0 && manualPaths.length === files.length) {
        process.stderr.write(`suites: ${manualPaths.join(", ")} ${manualPaths.length === 1 ? "is a manual suite that spends" : "are manual suites that spend"} real model allowance: run with --manual to mean it\n`);
        process.exit(1);
    }
    return { unit: paths(false), integration: paths(true), manual: manualPaths };
})();

// Set by a gate that reads failures back as units (failure-units.mjs); each run then also writes a JUnit report there.
const junitDir = process.env.SUITES_JUNIT_DIR;
const packageName = JSON.parse(readFileSync("package.json", "utf8")).name;
if (junitDir !== undefined && junitDir !== "") {
    mkdirSync(junitDir, { recursive: true });
}
const report = (kind) =>
    junitDir === undefined || junitDir === ""
        ? []
        : ["--reporter=junit", `--reporter-outfile=${junitFile(junitDir, packageName, kind)}`];

// Every temp file the tests make lands in here and goes when this process ends, however it does (run-tmp.ts): each way
// out below is a `process.exit`, a stopping signal's included (`forward`), and a SIGKILL's is swept by a later run.
const runTmp = makeRunTmp();
process.on("exit", () => removeRunTmp(runTmp));

// Where requires() (@intentic/testing/requires) records each test that stood down for a missing machine condition; read
// once both runs end, so a skip that no title scrolled past is still counted.
const stoodDown = join(runTmp, "stood-down");
writeFileSync(stoodDown, "");

const reportStoodDown = () => {
    const lines = readFileSync(stoodDown, "utf8")
        .split("\n")
        .filter((line) => line !== "");
    if (lines.length === 0) {
        return;
    }
    const byWhy = new Map();
    for (const line of lines) {
        const why = line.slice(0, line.indexOf("\t"));
        byWhy.set(why, (byWhy.get(why) ?? 0) + 1);
    }
    const counted = [...byWhy].map(([why, count]) => `${count} for want of ${why}`).join(", ");
    process.stderr.write(
        `\nsuites: ${lines.length} stood down on this machine (${counted}); CI runs them, and fails where it cannot unless the test declares CI goes without it (absentOnCi) or names the CI lane that provides it (lane)\n`,
    );
};

// The files of one kind a run will see, for the worker count and the stall watch: the chosen ones, or every one bun
// would discover.
const filesFor = (integration) =>
    chosen === undefined
        ? globSync(TEST_FILES, { exclude: IGNORES }).filter((file) => !MANUAL_NAME.test(file) && INTEGRATION_NAME.test(file) === integration)
        : integration
          ? chosen.integration
          : chosen.unit;

// ON CI, bun's output passes through a watch that ends a run bun finished and never exited (bun-progress.mjs): run
// 37694899281's verify-clocks reported every file and then held its runner for 27 minutes until the job timed out.
// Anywhere else bun keeps the terminal, colours and all.
const watchStalls = process.env.CI === "true" && !watch;
// Off a terminal (an agent's command, a redirected log) bun's output is read the same way, without ending anything, so a
// run that fails with no failing test can be said why (explainExit). A terminal keeps bun's own colours.
const readOutput = watchStalls || (!watch && !process.stdout.isTTY);

// `--isolate`: a fresh module registry per file, so a `jest.mock` one suite installs never reaches the next.
// Every bun process of the run is held under a memory ceiling (memory-ceiling.mjs): one that passes it is a test
// holding memory it never gives back, and the run is killed there rather than left to swap the machine to a halt.
// `files` are the ones the run will see, whose count sizes its workers; a watch passes none and runs bun's default.
// `timeoutMs` is the run's per-test timeout, which tells the stall watch how long a silent test may still be running.
const run = async (extra, selection, files, timeoutMs, kind) => {
    // A throwaway home per run, sharing only ~/.cache (throwaway-home.ts says why, and why a junction on Windows).
    const home = makeThrowawayHome(undefined, (line) => process.stderr.write(`suites: ${line}\n`), runTmp);
    const { workers, release } = files === undefined ? { workers: undefined, release: () => {} } : await sized(files.length);
    const parallel = workers === undefined ? [] : [`--parallel=${workers}`];
    const timings = kind === "watch" ? [] : timingArgs(process.env.TEST_TIMINGS_DIR, packageName, kind);
    try {
        const child = spawn(
            BUN,
            ["test", `--conditions=${SOURCE_CONDITION}`, "--isolate", "--pass-with-no-tests", ...timings, ...flags, ...parallel, ...extra, ...selection],
            {
                stdio: readOutput ? ["inherit", "pipe", "pipe"] : "inherit",
                env: { ...process.env, ...tmpEnv(runTmp), HOME: home, USERPROFILE: home, [STOOD_DOWN_FILE]: stoodDown },
            },
        );
        const stalls = readOutput ? watchProgress(child, { expected: files ?? [], timeoutMs, judge: watchStalls && files !== undefined }) : undefined;
        const ceiling = ceilingBytes();
        let killed = false;
        const stop = watchMemory(child, {
            ceiling,
            onExceed: ({ pid, held }) => {
                killed = true;
                process.stderr.write(
                    `\nsuites: bun process ${pid} held ${formatGiB(held)}, past the ${formatGiB(ceiling)} a test process may hold, so the run was killed. ` +
                        `A suite is keeping memory it never releases: the file it ran is among the last ones named above. ` +
                        `TEST_MEMORY_CEILING_MB moves the ceiling (0 turns it off).\n`,
                );
            },
        });
        // A stopped run stops its tests too: bun's workers sit in process groups of their own, which nothing that
        // ends this process by group would reach.
        const forward = (signal) => {
            for (const pid of processTree(child.pid ?? -1).toReversed()) {
                try {
                    process.kill(pid, signal);
                } catch {
                    // allow(silent-catch): a process already gone is what the signal was for
                }
            }
            process.exit(128 + (signal === "SIGINT" ? 2 : 15));
        };
        process.once("SIGTERM", forward);
        process.once("SIGINT", forward);
        const closed = new Promise((resolve) => child.on("close", resolve));
        const exit = await new Promise((resolve) => {
            child.on("error", () => resolve({ code: 1, signal: null }));
            child.on("exit", (code, signal) => resolve({ code, signal }));
        });
        // Output piped through the watch is all read once its streams close, which follows the exit, unless a process
        // the run left behind holds them open: then a second is all it is waited for.
        await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 1_000).unref())]);
        const exited = exit.code ?? (exit.signal === null ? 1 : 128);
        // A run the stall watch ended keeps the verdict it read off bun's output, not the kill's exit code.
        const decided = stalls?.();
        const status = decided?.status ?? exited;
        const peak = stop();
        if (peak !== undefined) {
            // The ceiling is per process; the whole tree's peak is what the machine felt, which is what a bench measures.
            const tree = peak.total > peak.held ? ` (${formatSize(peak.total)} across all its processes at once)` : "";
            process.stderr.write(
                `suites: the largest bun process of this run peaked at ${formatSize(peak.held)} of the ${formatGiB(ceiling)} ceiling${tree}\n`,
            );
        }
        if (decided === undefined && status !== 0) {
            for (const line of explainExit({ code: exit.code, signal: exit.signal, progress: stalls?.progress, killed })) {
                process.stderr.write(`${line}\n`);
            }
        }
        process.off("SIGTERM", forward);
        process.off("SIGINT", forward);
        return status;
    } finally {
        release();
        removeThrowawayHome(home);
    }
};

// A dependency whose dist is older than its source fails imports here exactly as it fails a typecheck, and reads as the
// code's fault (dist-staleness.mjs): rebuilt before anything runs (dist-rebuild.mjs), and said once either way.
// CI builds its dist before it tests, so only here; INTENTIC_DIST_REBUILD=0 keeps it to the warning.
if (process.env.CI !== "true") {
    try {
        const stale = staleDist({ forPackage: process.cwd() });
        if (stale.length > 0) {
            const outcome = process.env.INTENTIC_DIST_REBUILD === "0" ? { ok: false, seconds: 0, failed: "INTENTIC_DIST_REBUILD=0" } : rebuildStale(stale);
            process.stderr.write(`suites: ${rebuildNote(stale, outcome)}\n`);
        }
    } catch (error) {
        process.stderr.write(`suites: could not check for stale dist (${error instanceof Error ? error.message : String(error)})\n`);
    }
}

if (manual) {
    // Asked for by name only, never as "everything": a manual run with no filter would spend on every eval at once.
    if (watch || filters.length === 0 || chosen === undefined || chosen.manual.length === 0) {
        process.stderr.write("suites: --manual runs the *.eval.test.* files its filters name, and these name none (and it does not --watch)\n");
        process.exit(1);
    }
    const status = await run(
        [`--timeout=${MANUAL_TIMEOUT_MS}`, ...report("eval"), ...ignoreArgs(IGNORES)],
        chosen.manual,
        chosen.manual,
        MANUAL_TIMEOUT_MS,
        "eval",
    );
    reportStoodDown();
    process.exit(status);
}

if (watch) {
    // One run: a watch never exits, so the second run would never start; the larger budget keeps a slow suite alive.
    const status = await run(["--watch", `--timeout=${INTEGRATION_TIMEOUT_MS}`, ...ignoreArgs([...IGNORES, ...MANUAL_GLOBS])], filters, undefined, INTEGRATION_TIMEOUT_MS, "watch");
    reportStoodDown();
    process.exit(status);
}

// A kind the filters chose no file of is not run at all: an empty explicit list would mean "everything" to bun.
const unit =
    chosen?.unit.length === 0
        ? 0
        : await run(
              [`--timeout=${UNIT_TIMEOUT_MS}`, ...report("unit"), ...ignoreArgs([...IGNORES, ...INTEGRATION_GLOBS, ...MANUAL_GLOBS])],
              chosen?.unit ?? [],
              filesFor(false),
              UNIT_TIMEOUT_MS,
              "unit",
          );
const integration =
    unitOnly || chosen?.integration.length === 0
        ? 0
        : await run(
              [`--timeout=${INTEGRATION_TIMEOUT_MS}`, ...report("integration"), ...ignoreArgs([...IGNORES, ...MANUAL_GLOBS])],
              chosen?.integration ?? INTEGRATION_FILTERS,
              filesFor(true),
              INTEGRATION_TIMEOUT_MS,
              "integration",
          );
reportStoodDown();
process.exit(unit === 0 && integration === 0 ? 0 : 1);
