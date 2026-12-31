import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type JunitCase, junitCases, SOURCE_CONDITION } from "../../../scripts/verify/failure-units.mjs";
import { ceilingBytes } from "../../../scripts/lib/memory-ceiling.mjs";
import { sealed } from "./sealed.ts";
import { brokenCeiling, type MemoryWatch } from "./watch.ts";

// One `bun test` of chosen files, sealed off, with one file broken or none: what each case did, and which files never
// got to report.

const SETUP = fileURLToPath(new URL("./trial-setup.ts", import.meta.url));
// Bun's own start and the preloads, on a busy machine.
const START_MS = 10_000;

export interface Bench {
    /** The bun to run. */
    readonly bun: string;
    /** The package's absolute directory, where its bunfig.toml is. */
    readonly cwd: string;
    /** An existing folder of this measurement's own, for each trial's scratch. */
    readonly tmp: string;
    /** What compiled sources are kept in between trials. */
    readonly cache: string;
    /** Runs what follows it in the tree the measurement is of; empty for the checkout as it stands (compare.ts). */
    readonly wrap?: readonly string[] | undefined;
    /** Holds each run to what it may take of memory (watch.ts). */
    readonly watch: MemoryWatch;
}

export interface Trial {
    readonly files: readonly string[];
    /** The source it is to see broken, by absolute path, and its whole text as broken. */
    readonly broken?: { readonly file: string; readonly text: string } | undefined;
    /** Read which lines each file ran, too. */
    readonly coverage?: boolean;
    /** What the files took unbroken, all together, and the slowest of their cases. */
    readonly usualMs: number;
    readonly slowestMs: number;
    /** The most any of the files held unbroken; what a broken run may hold follows from it. */
    readonly peakBytes: number;
}

export interface Outcome {
    readonly cases: readonly JunitCase[];
    /** Files of the trial no case of which was reported: it did not load, or the process ended first. */
    readonly silent: readonly string[];
    readonly ms: number;
    /** Stopped: past its time, or past the memory a test may hold. */
    readonly stopped: boolean;
    readonly code: number;
    readonly lcov: string;
    readonly peakBytes: number;
}

const readOr = (path: string): string => {
    try {
        return readFileSync(path, "utf8");
    } catch {
        // a process that ended early wrote no report, which is what `silent` says
        return "";
    }
};

/** A case's own limit: long past what it takes unbroken, so what passes it hangs, and says so by name. */
const caseLimitMs = (slowestMs: number): number => Math.max(3_000, 4 * Math.round(slowestMs) + 1_000);

// A loop that lost its end never gives a case's limit its turn. It is stopped by the processor time it burnt, which is
// the same on a busy machine as on a quiet one; the clock only ends what waits for ever.
const SPUN_SECONDS = 4;
// Nor may a file grow without end: a gigabyte, in the blocks of 512 bytes `ulimit` counts in.
const FILE_BLOCKS = 2 * 1024 ** 2;
const limited = (usualMs: number): string[] => [
    "sh",
    "-c",
    'ulimit -t "$1"; ulimit -f "$2"; shift 2; exec "$@"',
    "sh",
    String(SPUN_SECONDS + Math.ceil((4 * usualMs) / 1_000)),
    String(FILE_BLOCKS),
];

export const runTrial = async (bench: Bench, trial: Trial): Promise<Outcome> => {
    const { files, broken, coverage = false, usualMs, slowestMs, peakBytes } = trial;
    const scratch = mkdtempSync(join(bench.tmp, "trial-"));
    const report = join(scratch, "report.xml");
    const caches = { VUE_SFC_CACHE_DIR: join(bench.cache, "vue"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(bench.cache, "bun") };
    for (const dir of Object.values(caches)) {
        mkdirSync(dir, { recursive: true });
    }
    const limit = caseLimitMs(slowestMs);
    const args = [
        ["test", `--conditions=${SOURCE_CONDITION}`, "--isolate", `--timeout=${String(limit)}`, "--preload", SETUP],
        ["--reporter=junit", `--reporter-outfile=${report}`],
        coverage ? ["--coverage", "--coverage-reporter=lcov", `--coverage-dir=${scratch}`] : [],
        files.map((file) => `./${file}`),
    ].flat();
    // Unbroken code may add to the caches; broken code only reads them. Its text is never written over the source: when the
    // tool that did this for the repository until December 2026 (Stryker, in place) was killed partway, it left 12,956
    // instrumented files in the owner's tree (2026-12-02), and 15 more the day after.
    const copy = `${scratch}.broken`;
    if (broken !== undefined) {
        writeFileSync(copy, broken.text);
    }
    const access = broken === undefined ? { writable: [bench.cache] } : { readable: [bench.cache], instead: { of: broken.file, file: copy } };
    const seal = sealed({ scratch, cwd: bench.cwd, ...access });
    const [program = "", ...before] = [...(bench.wrap ?? []), ...seal, ...limited(usualMs), bench.bun];
    const started = Date.now();
    try {
        const child = spawn(program, [...before, ...args], {
            cwd: bench.cwd,
            stdio: "ignore",
            detached: true,
            env: { ...process.env, ...caches, CI: "" },
        });
        let stopped = false;
        const kill = (): void => {
            stopped = true;
            try {
                // The namespace's first process goes, and the kernel ends every other in it.
                process.kill(-(child.pid ?? 0), "SIGKILL");
            } catch {
                // it ended between the decision and the signal
            }
        };
        const watched =
            child.pid === undefined
                ? undefined
                : bench.watch.started(child.pid, broken === undefined ? ceilingBytes() || Number.POSITIVE_INFINITY : brokenCeiling(peakBytes), kill);
        const timer = setTimeout(kill, START_MS + 4 * usualMs + 2 * limit);
        const code = await new Promise<number>((resolve, reject) => {
            child.on("error", reject);
            child.on("close", (status) => resolve(status ?? 128));
        });
        clearTimeout(timer);
        const held = watched?.() ?? 0;
        const cases = junitCases(readOr(report));
        const reported = new Set(cases.map(({ file }) => file));
        return {
            cases,
            silent: files.filter((file) => !reported.has(file)),
            ms: Date.now() - started,
            stopped,
            code,
            lcov: coverage ? readOr(join(scratch, "lcov.info")) : "",
            peakBytes: held,
        };
    } finally {
        rmSync(scratch, { recursive: true, force: true });
        rmSync(copy, { force: true });
    }
};
