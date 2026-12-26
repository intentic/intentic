import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { baselineFor, machineLoad, mainAt, placeOf, type RecordedBaseline, sameTest, seenAgo, testId } from "../../../../_sandbox/output-cleaners/src/test-digest.mjs";
import { type RecordedRun, type RecordedTest, passedIn, recordRun } from "../../../../_sandbox/output-cleaners/src/test-outcomes.mjs";
import { parseTestRun, type ParsedTest } from "../../../../_sandbox/output-cleaners/src/test-runs.mjs";
import { baseView, type Change, changeSince } from "./base-view.ts";

// WHAT A FAILED RUN SAYS OF THE BASE COMMIT: for each failing test, whether it also fails where this work started (where
// HEAD leaves the main line). 190 of 1,295 conversations argued that by hand, 12 to 26 December 2026, and the sandbox's
// own record of runs at main could answer only 29 of the 1,000-odd failures its digest listed: nobody had run those
// tests there. So a run that fails looks in the record, and what the record lacks it runs there itself (base-view.ts)
// where that costs a few seconds, and records that for whoever fails the same test next. The run's own exit status is
// never touched: this is a fact beside the failure, not an excuse for it.

// What finding out may cost: the failing files' own time, estimated from this run, and the files. Past that the lines say
// it was not looked up. Everything the look does, git's work included, ends within SLACK times the estimate, or LEAST_MS
// for a small one: on a machine out of memory a look at one 1.3 s file ran on for 48 s (2026-12-26).
const MOST_FILES = 5;
const WORTH_MS = 15_000;
const SLACK = 2;
const LEAST_MS = 8_000;
// A file's load and the runner's start, beside its tests' own time.
const LOAD_MS = 1_500;
// A failing test's time here says how long it waited for what never came, not what it takes where it passes.
const FAILED_COSTS_MS = 1_000;
const SHOWN = 20;

export interface FailedRun {
    // Every line bun printed, without its colours.
    readonly lines: readonly string[];
    // Files that threw outside any test (they did not load, or something rejected after the last test).
    readonly threw: readonly string[];
}

export interface BaseVerdictOptions {
    readonly runs: readonly FailedRun[];
    // The package's directory, where bun ran.
    readonly cwd: string;
    // An empty directory of this run's own.
    readonly tmp: string;
    // Where the sandbox records test runs; undefined outside one.
    readonly recordDir?: string | undefined;
    readonly by?: string | undefined;
    // The package's `pretest`: what it generates from its source before its tests can load.
    readonly setup?: string | undefined;
    // Runs these files as the failed run did, behind the command given, and answers with what it printed.
    readonly runThere: (files: readonly string[], wrap: readonly string[], limitMs: number) => Promise<FailedRun>;
    readonly now?: () => number;
}

type Verdict = { readonly kind: "fails" | "passes" | "absent" | "unknown"; readonly note?: string };

interface Failure {
    readonly id: string;
    readonly name: string;
    // As bun named it, relative to the package.
    readonly file: string;
    readonly line?: string | undefined;
}

const DID_NOT_LOAD = "threw outside any test";
const TOOK = /^\((?:pass|fail)\) .+ \[([\d.]+)(ms|s)\]$/u;
const HEADING = /^(\S.*\.[cm]?[jt]sx?):$/u;

const git = (cwd: string, args: readonly string[]): string | undefined => {
    try {
        return execFileSync("git", [...args], { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
        // git has no such file at that commit, which is what the caller asks
        return undefined;
    }
};

/** What each file's tests took, a failed one at most FAILED_COSTS_MS. */
const timesByFile = (lines: readonly string[]): Map<string, number> => {
    const times = new Map<string, number>();
    let file = "";
    for (const line of lines) {
        file = HEADING.exec(line)?.[1] ?? file;
        const [, amount, unit] = TOOK.exec(line) ?? [];
        if (amount !== undefined) {
            const took = Number(amount) * (unit === "s" ? 1000 : 1);
            times.set(file, (times.get(file) ?? 0) + (line.startsWith("(fail)") ? Math.min(took, FAILED_COSTS_MS) : took));
        }
    }
    return times;
};

const testsOf = (run: FailedRun, prefix: string): RecordedTest[] => {
    const named = (parseTestRun(run.lines)?.tests ?? []).filter((test): test is ParsedTest & { file: string } => test.file !== undefined);
    const threw = run.threw.map((file) => ({ file, name: DID_NOT_LOAD, outcome: "fail" as const }));
    return [...named, ...threw].map((test) => {
        const placed = { ...test, file: join(prefix, test.file) };
        return { ...placed, id: testId(placed) };
    });
};

// A test the base has no trace of: its file is not there, or its title stands in the file here and not in the file there.
const isNew = (failure: Failure, here: string, there: string | undefined): boolean => {
    if (there === undefined) {
        return true;
    }
    const title = failure.name.split(" > ").at(-1) ?? failure.name;
    return failure.name !== DID_NOT_LOAD && here.includes(title) && !there.includes(title);
};

// What recorded runs at one commit say of a test.
const recorded = (failure: Failure, runs: readonly RecordedRun[], now: number): Verdict | undefined => {
    const failed = runs.find((run) => run.failed.some((test) => sameTest(test, failure)));
    const passed = runs.find((run) => passedIn(run, failure.id));
    if (failed !== undefined) {
        return { kind: "fails", note: `seen ${seenAgo(now - failed.at)}${passed === undefined ? "" : ", and passed there too"}` };
    }
    return passed === undefined ? undefined : { kind: "passes", note: `seen ${seenAgo(now - passed.at)}` };
};

const WORDS = { fails: "also fails there", passes: "passes there", absent: "not there, a new test", unknown: "not known" } satisfies Record<Verdict["kind"], string>;
const ORDER: readonly Verdict["kind"][] = ["passes", "absent", "unknown", "fails"];

const linesOf = (at: string, how: string, verdicts: readonly { failure: Failure; verdict: Verdict }[]): string[] => {
    const sorted = verdicts.toSorted((a, b) => ORDER.indexOf(a.verdict.kind) - ORDER.indexOf(b.verdict.kind));
    const more = sorted.length - SHOWN;
    return [
        `suites: at ${at}, where this work started${how}:`,
        ...sorted.slice(0, SHOWN).map(({ failure, verdict }) => `  ${WORDS[verdict.kind]}${verdict.note === undefined ? "" : ` (${verdict.note})`}: ${failure.file} > ${failure.name}`),
        ...(more > 0 ? [`  and ${String(more)} more`] : []),
    ];
};

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/** The lines a failed run ends with, none where nothing can be said of the base commit. */
export const baseVerdict = async (options: BaseVerdictOptions): Promise<string[]> => {
    const { runs, cwd, tmp, recordDir, by, setup, runThere, now = Date.now } = options;
    const place = placeOf(cwd);
    const prefix = place === undefined ? "" : relative(place.top, cwd);
    // Another repository's folder shown inside this one has no history here to compare with.
    if (place?.fork === undefined || git(place.top, ["cat-file", "-e", `${place.fork}:${join(prefix, "package.json")}`]) === undefined) {
        return [];
    }
    const { top, fork } = place;
    const failures = runs
        .flatMap((run) => testsOf(run, prefix))
        .filter((test) => test.outcome === "fail")
        .map(({ id, name, file = "", line }) => ({ id, name, line, file: relative(prefix, file) }));
    if (failures.length === 0) {
        return [];
    }
    const at = mainAt(fork);
    const known: RecordedBaseline | undefined = recordDir === undefined ? undefined : baselineFor(recordDir, top, fork);
    const verdicts = new Map<Failure, Verdict>();
    for (const [file, own] of Map.groupBy(failures, (failure) => failure.file)) {
        const here = readFileSync(join(cwd, file), "utf8");
        const there = git(top, ["show", `${fork}:${join(prefix, file)}`]);
        for (const failure of own) {
            const said = known?.sha === fork ? recorded(failure, known.runs, now()) : undefined;
            if (said !== undefined) {
                verdicts.set(failure, said);
            } else if (isNew(failure, here, there)) {
                verdicts.set(failure, { kind: "absent" });
            }
        }
    }
    const open = failures.filter((failure) => !verdicts.has(failure));
    const change = open.length === 0 ? undefined : changeSince(top, fork, LEAST_MS);
    if (change !== undefined && change.added.length + change.modified.length + change.removed.length === 0) {
        if (verdicts.size === 0) {
            return [`suites: this checkout is ${at} unchanged, so these fail there`];
        }
        for (const failure of open) {
            verdicts.set(failure, { kind: "fails", note: "this checkout is it, unchanged" });
        }
    }
    const looked = change === undefined || open.every((failure) => verdicts.has(failure)) ? { how: "" } : await lookThere({ ...options, open, change, top, fork, prefix });
    if (looked.run !== undefined) {
        const tests = testsOf(looked.run, prefix);
        for (const failure of open) {
            const there = tests.find((test) => test.id === failure.id);
            // A file that threw there said nothing of the tests it never reached.
            verdicts.set(failure, there === undefined ? { kind: failure.name === DID_NOT_LOAD ? "passes" : "unknown" } : { kind: there.outcome === "fail" ? "fails" : "passes" });
        }
        if (recordDir !== undefined) {
            const files = [...new Set(open.map(({ file }) => file))].join(" ");
            const parsed = parseTestRun(looked.run.lines);
            const load = machineLoad();
            recordRun(
                recordDir,
                { repo: place.repo, sha: fork, tree: "clean", fork, mainRef: place.mainRef, baseline: true, command: `suites ${files}`, by, runners: ["bun"], partial: looked.partial ?? false, counts: parsed?.counts ?? { passed: 0, failed: 0, ignored: 0 }, tests, load },
                now(),
            );
        }
    }
    for (const failure of open) {
        if (!verdicts.has(failure)) {
            // The nearest recorded commit, where nothing could be run at this one.
            const near = known === undefined || known.sha === fork ? undefined : recorded(failure, known.runs, now());
            verdicts.set(failure, near === undefined ? { kind: "unknown" } : { ...near, note: `at ${mainAt(known?.sha ?? "")}, ${near.note ?? ""}` });
        }
    }
    const all = failures.map((failure) => ({ failure, verdict: verdicts.get(failure) ?? { kind: "unknown" as const } }));
    return all.every(({ verdict }) => verdict.kind === "unknown") && looked.how === "" ? [] : linesOf(at, looked.how, all);
};

interface Look extends BaseVerdictOptions {
    readonly open: readonly Failure[];
    readonly change: Change;
    readonly top: string;
    readonly fork: string;
    readonly prefix: string;
}

// Runs the files of the failures nothing is known of at the base, where that is worth its time. `how` is what the lines
// say of it.
const lookThere = async ({ open, change, top, fork, prefix, runs, tmp, setup, runThere, now = Date.now }: Look): Promise<{ how: string; run?: FailedRun; partial?: boolean }> => {
    const files = [...new Set(open.map(({ file }) => file))];
    const times = timesByFile(runs.flatMap(({ lines }) => lines));
    const estimate = files.reduce((sum, file) => sum + LOAD_MS + (times.get(file) ?? 0), 0);
    if (files.length > MOST_FILES || estimate > WORTH_MS) {
        return { how: ` (${String(files.length)} file${files.length === 1 ? "" : "s"}, about ${String(Math.round(estimate / 1000))} s, not run there)` };
    }
    const started = now();
    const limit = Math.max(LEAST_MS, SLACK * estimate);
    const dir = mkdtempSync(join(tmp, "base-"));
    const view = baseView({ top, commit: fork, change, cwd: join(top, prefix), dir, setup, limitMs: limit });
    const left = limit - (now() - started);
    if (view === undefined || left <= 0) {
        return { how: left <= 0 ? ` (not run there: laying its files out took ${seconds(now() - started)})` : "" };
    }
    const run = await runThere(files, view.wrap, left);
    const took = now() - started;
    if (!view.ready()) {
        return { how: took < limit ? "" : ` (not run there: laying its files out took ${seconds(took)})` };
    }
    const finished = parseTestRun(run.lines)?.summarized ?? false;
    return { how: finished ? ` (run there now, ${seconds(took)})` : ` (run there now, stopped after ${seconds(took)})`, run, partial: !finished };
};
