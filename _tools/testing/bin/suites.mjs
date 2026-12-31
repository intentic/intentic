#!/usr/bin/env node
// A package's test script: `suites [--watch] [filter...]`. Two `bun test` runs, since a run has one budget and the
// two kinds cannot share it: unit suites get a hang detector, `*.integration.test.*` and `*.e2e.test.*` get the
// machine's time. Both read the package's own bunfig.toml (preload, ignore patterns) from the working directory.
// `*.eval.test.*` files spend real model allowance: neither run sees them, and only `suites --manual <filter>` runs them.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { freemem } from "node:os";
import { join } from "node:path";
import { matchedNoName, namesTests, splitArgs } from "../src/suites/args.ts";
import { discoverTests } from "../src/suites/discover.ts";
import { makeRunTmp, removeRunTmp, tmpEnv } from "../src/suites/run-tmp.ts";
import { keepRun, RECORD_DIR, resultsOf, treeState } from "../src/suites/run-record.ts";
import { inShard, shardOf } from "../src/suites/shard.ts";
import { makeThrowawayHome, removeThrowawayHome, transpilerCache } from "../src/throwaway-home.ts";
import { timingArgs } from "../src/timings.ts";
import { askFree } from "../../constants/src/memory-room.mjs";
import { INTEGRATION_MARKERS, INTEGRATION_NAME, MANUAL_MARKERS, MANUAL_NAME, STOOD_DOWN_FILE, SUITE_TIMEOUTS } from "../../constants/src/test-suites.mjs";
import { junitFile, SOURCE_CONDITION } from "../../scripts/verify/failure-units.mjs";
import { staleDist } from "../../scripts/build/dist-staleness.mjs";
import { rebuildNote, rebuildStale } from "../../scripts/build/dist-rebuild.mjs";
import { explainExit, watchProgress } from "../../scripts/lib/bun-progress.mjs";
import { installedBun } from "../../scripts/lib/installed-bun.mjs";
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
        // One file is one worker's work, so what is free is asked only where there is a choice, and over the daemon's
        // socket from here: `standaloneWorkers()` on its own starts a node to ask it.
        const workers = files > 1 ? standaloneWorkers((await askFree()).freeBytes ?? freemem()) : 1;
        return { workers: String(workers), release: () => {} };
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
        // no git or no repository (an unpacked tarball) leaves the fixed list and the bunfig's own patterns
        return [];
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
            "Any bun test flag goes through with its value: `suites foo -t \"a test's name\"` runs the tests of that name in those files.",
            "--unit runs the unit files alone, as a lane on a host the integration suites were not written for does.",
            "SUITES_SHARD=2/3 runs the second of three parts of a whole run (no filter), as CI's test lanes do; each file is in one part.",
            "",
        ].join("\n"),
    );
    process.exit(0);
}
const given = splitArgs(args);
const watch = args.includes("--watch");
// The unit run alone: CI's Windows lane, whose host carries none of what the integration suites stand up.
const unitOnly = args.includes("--unit");
const manual = args.includes("--manual");
const workerGib = Number(args.map((arg) => WORKER_GIB.exec(arg)?.[1]).find((gib) => gib !== undefined) ?? 1);
const flags = given.flags.filter((arg) => !["--watch", "--unit", "--manual"].includes(arg) && !WORKER_GIB.test(arg));
// bun matches a positional filter as a substring of the file's path, which it spells without a leading "./".
const filters = given.filters.map((arg) => arg.replace(/^\.\//u, ""));
// A filter in forward slashes on Windows, as the discovered paths are spelled everywhere; elsewhere a backslash is an
// ordinary character of a name.
const slashed = (path) => (process.platform === "win32" ? path.replaceAll("\\", "/") : path);

// bun ORs positional filters, so a path filter beside the integration markers would still run every integration
// file; with filters, the files are chosen here and each run is handed only its own kind, as explicit paths.
let everyFile;
const discovered = () => (everyFile ??= discoverTests(IGNORES));
// One part of a whole run (SUITES_SHARD, ../src/suites/shard.ts). A filter names its files itself, so it is never cut
// down: the gate re-runs a failed file by name on the runner whose part it was (quarantine.mjs).
const shard = shardOf(process.env.SUITES_SHARD);
const chosen = (() => {
    if (watch || (filters.length === 0 && shard === undefined)) {
        return undefined;
    }
    const wanted = filters.map((filter) => slashed(filter).replace(/^\.\//u, ""));
    const files = discovered().filter((file) => (filters.length === 0 ? inShard(file, shard) : wanted.some((filter) => file.includes(filter))));
    if (filters.length === 0) {
        process.stderr.write(`suites: part ${String(shard.index)} of ${String(shard.count)}: ${String(files.length)} of ${String(discovered().length)} test files\n`);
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

// Every temp file the tests make lands in here and goes when this process ends, however it does (run-tmp.ts): each way
// out below is a `process.exit`, a stopping signal's included (`forward`), and a SIGKILL's is swept by a later run.
const runTmp = makeRunTmp();
process.on("exit", () => removeRunTmp(runTmp));

// Where the sandbox keeps what its test runs found, undefined outside one (and where INTENTIC_TEST_OUTCOMES=0 says not to).
const logs = process.env.INTENTIC_TERMINAL_LOGS_DIR ?? "";
const keptUnder = (name) => (logs === "" || process.env.INTENTIC_TEST_OUTCOMES === "0" ? undefined : join(logs, "..", name));
// Set on another machine by the sandbox that sent the run there (_sandbox/sandbox/bin/offload-run), which keeps the line.
const sentFile = process.env.SUITES_RECORD_FILE ?? "";
const recordDir = keptUnder(RECORD_DIR);
const record =
    watch || process.env.CI === "true" ? undefined : sentFile !== "" ? { file: sentFile } : recordDir === undefined ? undefined : { dir: recordDir };
// Read before the first test: what the tests see, whatever is edited beside them while they run.
const seen = record === undefined ? undefined : treeState(process.cwd(), sentFile !== "");

// Each run writes a JUnit report where a gate asks for one, to read failures back as units (failure-units.mjs), or beside
// its temp files for the record of runs (../src/suites/run-record.ts).
const askedDir = process.env.SUITES_JUNIT_DIR ?? "";
const junitDir = askedDir !== "" ? askedDir : seen === undefined ? undefined : join(runTmp, "junit");
const manifest = JSON.parse(readFileSync("package.json", "utf8"));
const packageName = manifest.name;
if (junitDir !== undefined) {
    mkdirSync(junitDir, { recursive: true });
}
const report = (kind) => (junitDir === undefined ? [] : ["--reporter=junit", `--reporter-outfile=${junitFile(junitDir, packageName, kind)}`]);

// What the runs just finished found, added to the record: called once, on each way out that ran tests.
const recordRuns = (kinds) => {
    if (record === undefined || seen === undefined || junitDir === undefined) {
        return;
    }
    const reports = kinds.map((kind) => junitFile(junitDir, packageName, kind)).filter((path) => existsSync(path));
    const files = Object.assign({}, ...reports.map((path) => resultsOf(readFileSync(path, "utf8"))));
    if (Object.keys(files).length > 0) {
        keepRun(record, { v: 1, at: Date.now(), ...seen, by: process.env.INTENTIC_TURN_OWNER, files });
    }
};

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
        ? discovered().filter((file) => !MANUAL_NAME.test(file) && INTEGRATION_NAME.test(file) === integration)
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
// What a run printed is kept for what a failed one says of the base commit, but for a run so long that keeping it costs
// more than that is worth.
const KEPT_LINES = 200_000;

const SILENT = { write: () => true };

// CI's hosts outlive their runs and nothing there prunes bun's cache, so a run on CI keeps one to itself.
const CACHE_ENV = process.env.CI === "true" ? {} : { BUN_RUNTIME_TRANSPILER_CACHE_PATH: transpilerCache() };

// `--isolate`: a fresh module registry per file, so a `jest.mock` one suite installs never reaches the next.
// Every bun process of the run is held under a memory ceiling (memory-ceiling.mjs): one that passes it is a test
// holding memory it never gives back, and the run is killed there rather than left to swap the machine to a halt.
// `files` are the ones the run will see, whose count sizes its workers; a watch passes none and runs bun's default.
// `timeoutMs` is the run's per-test timeout, which tells the stall watch how long a silent test may still be running.
// `there` is a run of the base commit's files rather than this checkout's: the command that lays them out (`wrap`), and
// how long it may take. It prints nothing: what it said is the caller's to read. Answers with bun's verdict, the lines it
// printed (undefined where they were not kept) and the files that threw outside any test.
const run = async (extra, selection, files, timeoutMs, kind, there) => {
    // A throwaway home per run, sharing only ~/.cache (throwaway-home.ts says why, and why a junction on Windows).
    const home = makeThrowawayHome(undefined, (line) => process.stderr.write(`suites: ${line}\n`), runTmp);
    const { workers, release } = files === undefined ? { workers: undefined, release: () => {} } : await sized(files.length);
    const parallel = workers === undefined ? [] : [`--parallel=${workers}`];
    const timings = kind === "watch" || there !== undefined ? [] : timingArgs(process.env.TEST_TIMINGS_DIR, packageName, kind);
    const [program, ...before] = [...(there?.wrap ?? []), BUN];
    let kept = [];
    try {
        const child = spawn(
            program,
            [...before, "test", `--conditions=${SOURCE_CONDITION}`, "--isolate", "--pass-with-no-tests", ...timings, ...flags, ...parallel, ...extra, ...selection],
            {
                stdio: readOutput ? ["inherit", "pipe", "pipe"] : "inherit",
                env: { ...process.env, ...CACHE_ENV, ...tmpEnv(runTmp), HOME: home, USERPROFILE: home, [STOOD_DOWN_FILE]: stoodDown },
            },
        );
        const stalls = readOutput
            ? watchProgress(child, {
                  expected: files ?? [],
                  timeoutMs,
                  judge: watchStalls && files !== undefined,
                  seen: (line) => {
                      kept = kept === undefined || kept.length === KEPT_LINES ? undefined : kept;
                      kept?.push(line);
                  },
                  out: there === undefined ? process.stdout : SILENT,
                  err: there === undefined ? process.stderr : SILENT,
              })
            : undefined;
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
        const end = (signal) => {
            for (const pid of processTree(child.pid ?? -1).toReversed()) {
                try {
                    process.kill(pid, signal);
                } catch {
                    // a process already gone is what the signal was for
                }
            }
        };
        const forward = (signal) => {
            end(signal);
            process.exit(128 + (signal === "SIGINT" ? 2 : 15));
        };
        const limit = there === undefined ? undefined : setTimeout(() => end("SIGKILL"), there.limitMs);
        process.once("SIGTERM", forward);
        process.once("SIGINT", forward);
        const closed = new Promise((resolve) => child.on("close", resolve));
        const exit = await new Promise((resolve) => {
            child.on("error", (unstarted) => resolve({ code: 1, signal: null, unstarted }));
            child.on("exit", (code, signal) => resolve({ code, signal }));
        });
        // Output piped through the watch is all read once its streams close, which follows the exit, unless a process
        // the run left behind holds them open: then a second is all it is waited for.
        await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 1_000).unref())]);
        clearTimeout(limit);
        const exited = exit.code ?? (exit.signal === null ? 1 : 128);
        // A run the stall watch ended keeps the verdict it read off bun's output, not the kill's exit code.
        const decided = stalls?.();
        const status = decided?.status ?? exited;
        const peak = stop();
        if (peak !== undefined && there === undefined) {
            // The ceiling is per process; the whole tree's peak is what the machine felt, which is what a bench measures.
            const tree = peak.total > peak.held ? ` (${formatSize(peak.total)} across all its processes at once)` : "";
            process.stderr.write(
                `suites: the largest bun process of this run peaked at ${formatSize(peak.held)} of the ${formatGiB(ceiling)} ceiling${tree}\n`,
            );
        }
        if (decided === undefined && status !== 0 && there === undefined) {
            for (const line of explainExit({ ...exit, progress: stalls?.progress, killed })) {
                process.stderr.write(`${line}\n`);
            }
        }
        process.off("SIGTERM", forward);
        process.off("SIGINT", forward);
        const threw = [...new Set((stalls?.progress.between ?? []).flatMap(({ file }) => (file === undefined ? [] : [file])))];
        return { status, lines: stalls === undefined ? undefined : kept, threw };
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
    const { status } = await run(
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
    const { status } = await run(["--watch", `--timeout=${INTEGRATION_TIMEOUT_MS}`, ...ignoreArgs([...IGNORES, ...MANUAL_GLOBS])], filters, undefined, INTEGRATION_TIMEOUT_MS, "watch");
    reportStoodDown();
    process.exit(status);
}

// The two kinds this runs, each with its budget and what its run leaves to the other.
const KINDS = {
    unit: { timeoutMs: UNIT_TIMEOUT_MS, ignores: [...IGNORES, ...INTEGRATION_GLOBS, ...MANUAL_GLOBS] },
    integration: { timeoutMs: INTEGRATION_TIMEOUT_MS, ignores: [...IGNORES, ...MANUAL_GLOBS] },
};
const argsOf = ({ timeoutMs, ignores }) => [`--timeout=${timeoutMs}`, ...ignoreArgs(ignores)];

// A kind the filters chose no file of is not run at all: an empty explicit list would mean "everything" to bun.
const NOT_RUN = { status: 0, lines: [], threw: [] };
const unit =
    chosen?.unit.length === 0 ? NOT_RUN : await run([...argsOf(KINDS.unit), ...report("unit")], chosen?.unit ?? [], filesFor(false), UNIT_TIMEOUT_MS, "unit");
const integration =
    unitOnly || chosen?.integration.length === 0
        ? NOT_RUN
        : await run([...argsOf(KINDS.integration), ...report("integration")], chosen?.integration ?? INTEGRATION_FILTERS, filesFor(true), INTEGRATION_TIMEOUT_MS, "integration");
reportStoodDown();
recordRuns(["unit", "integration"]);

// The failing files as the base commit has them, run as they were here, one kind after the other.
const runThere = async (files, wrap, limitMs) => {
    const until = Date.now() + limitMs;
    const said = { lines: [], threw: [] };
    for (const [kind, budget] of Object.entries(KINDS)) {
        const own = files.filter((file) => INTEGRATION_NAME.test(file) === (kind === "integration"));
        const left = until - Date.now();
        if (own.length > 0 && left > 0) {
            const { lines, threw } = await run(argsOf(budget), own.map((file) => `./${file}`), own, budget.timeoutMs, kind, { wrap, limitMs: left });
            said.lines.push(...(lines ?? []));
            said.threw.push(...threw);
        }
    }
    return said;
};

// What a failed run says of the commit this work started from (../src/suites/base-verdict.ts). Not on CI, whose gate
// compares with the base its own way (quarantine.mjs), nor on a terminal, whose output is not read. SUITES_BASE=0 turns
// it off.
const failed = [unit, integration].filter(({ status }) => status !== 0);
if (failed.length > 0 && process.env.CI !== "true" && process.env.SUITES_BASE !== "0" && failed.every(({ lines }) => lines !== undefined)) {
    try {
        const { baseVerdict } = await import("../src/suites/base-verdict.ts");
        const lines = await baseVerdict({
            runs: failed,
            cwd: process.cwd(),
            tmp: runTmp,
            recordDir: keptUnder("test-outcomes"),
            by: process.env.INTENTIC_TURN_OWNER,
            setup: manifest.scripts?.pretest,
            runThere,
        });
        process.stderr.write(lines.map((line) => `${line}\n`).join(""));
    } catch (error) {
        process.stderr.write(`suites: could not look at the base commit (${error instanceof Error ? error.message : String(error)})\n`);
    }
}
// One kind may hold no test of the name asked for; when neither does, nothing ran, and bun exits 0 on it.
const ranNone = namesTests(flags) && [unit, integration].every((ran) => ran === NOT_RUN || matchedNoName(ran.lines ?? []));
if (ranNone) {
    process.stderr.write("suites: no test has a name like that, so nothing was tested\n");
}
process.exit(unit.status === 0 && integration.status === 0 && !ranNone ? 0 : 1);
