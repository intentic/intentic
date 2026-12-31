import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { placeOf } from "../../../../_sandbox/output-cleaners/src/test-digest.mjs";
import { junitCases } from "../../../scripts/verify/failure-units.mjs";
import { changeSince } from "./base-view.ts";

// WHAT EVERY RUN OF `suites` LEAVES BEHIND, for one question asked later: did this test ever fail because the code was
// wrong (../worth/episodes.ts)? One line per run: each file's time and which of its cases passed and failed, and the
// state of the tree they ran on, so two runs can be told apart by what changed between them.
//
// The sandbox's other record of runs (output-cleaners' test-outcomes.mjs) is read off what a command printed, which is
// enough to say "that fails at main too" and not enough for this: of 620 failures in it on 2026-12-31, 41 had a later
// pass to compare with, because bun does not name the tests that pass when nobody watches. This one reads JUnit, which
// names them all.
//
// Lines are appended whole to a file an hour, which keeps each under the 5 MB the daemon's log pruner cuts a log at; it
// drops them at 30 days (_sandbox/sandbox/src/logs/log-files.ts). A run the sandbox sent to another machine leaves its
// line in SUITES_RECORD_FILE there, and bin/offload-run adds it to the record here.

/** The record's directory under the sandbox's logs. */
export const RECORD_DIR = "test-results";
// A branch this far from main says nothing useful about what fixed a test.
const MOST_CHANGED = 2_000;
const GIT_LIMIT_MS = 3_000;
const HOUR_FILE = /^\d{4}-\d{2}-\d{2}T\d{2}\.jsonl$/u;

export interface FileResult {
    readonly ms: number;
    /** The cases that passed, as `caseKey`s joined by spaces. */
    readonly passed: string;
    readonly failed: readonly string[];
}

/** The tree a run saw: a commit, and every file that differed from it, as git blob ids. */
export interface TreeState {
    /** Where the work left the main line; for a run sent to another machine, the commit it was sent on top of. */
    readonly base: string;
    /** Repository paths; an empty id is a file that was gone. */
    readonly changed: Readonly<Record<string, string>>;
}

export interface RunRecord extends TreeState {
    readonly v: 1;
    readonly at: number;
    readonly repo: string;
    /** The package's directory in the repository; the files below are relative to it. */
    readonly dir: string;
    readonly by?: string | undefined;
    readonly files: Readonly<Record<string, FileResult>>;
}

/** The short name a passing case is kept under. */
export const caseKey = (name: string): string => createHash("sha1").update(name).digest("hex").slice(0, 8);

/** A JUnit report's cases by file; a case reported twice passed only if it did both times. */
export const resultsOf = (xml: string): Record<string, FileResult> => {
    const files: Record<string, FileResult> = {};
    for (const [file, cases] of Map.groupBy(junitCases(xml), (found) => found.file)) {
        const failed = new Set(cases.filter((found) => found.failed).map((found) => found.name));
        const passed = new Set(cases.filter((found) => !found.failed && !found.skipped && !failed.has(found.name)).map((found) => found.name));
        files[file] = {
            ms: Math.round(cases.reduce((sum, found) => sum + found.seconds, 0) * 1000),
            passed: [...passed].map(caseKey).join(" "),
            failed: [...failed],
        };
    }
    return files;
};

const blobsOf = (top: string, paths: readonly string[]): string[] =>
    paths.length === 0
        ? []
        : execFileSync("git", ["hash-object", "--stdin-paths"], {
              cwd: top,
              encoding: "utf8",
              input: paths.map((path) => `${path}\n`).join(""),
              timeout: GIT_LIMIT_MS,
              maxBuffer: 16 * 1024 * 1024,
              stdio: ["pipe", "pipe", "ignore"],
          })
              .trim()
              .split("\n");

export interface Placed extends TreeState {
    readonly repo: string;
    readonly dir: string;
}

const parentOf = (top: string): string =>
    execFileSync("git", ["rev-parse", "HEAD^"], { cwd: top, encoding: "utf8", timeout: GIT_LIMIT_MS, stdio: ["ignore", "pipe", "ignore"] }).trim();

/**
 * The tree as it stands, read before a run starts; undefined outside a repository, or where git does not answer in time.
 * `sent` is a tree bin/offload-run sent to this machine: one commit of everything, on top of a commit its sandbox has.
 */
export const treeState = (cwd: string, sent = false): Placed | undefined => {
    try {
        const place = placeOf(cwd);
        const base = place !== undefined && sent ? parentOf(place.top) : place?.fork;
        if (place === undefined || base === undefined) {
            return undefined;
        }
        const { added, modified, removed } = changeSince(place.top, base, GIT_LIMIT_MS);
        const there = [...added, ...modified].filter((path) => !path.includes("\n"));
        if (there.length + removed.length > MOST_CHANGED) {
            return undefined;
        }
        const blobs = blobsOf(place.top, there);
        const changed = Object.fromEntries([
            ...there.map((path, index) => [path, blobs[index]?.slice(0, 12) ?? ""]),
            ...removed.map((path) => [path, ""]),
        ]) as Record<string, string>;
        return { repo: place.repo, dir: relative(place.top, cwd), base, changed };
    } catch {
        // git stopped at its limit, or a file went between the listing and the hash: this run goes unrecorded, and runs
        return undefined;
    }
};

/** Keeps one run in the record at `dir`, or at the end of `file`. One that cannot be written costs the record, never the run. */
export const keepRun = (to: { readonly dir: string } | { readonly file: string }, run: RunRecord): void => {
    const path = "file" in to ? to.file : join(to.dir, `${new Date(run.at).toISOString().slice(0, 13)}.jsonl`);
    try {
        mkdirSync(dirname(path), { recursive: true });
        appendFileSync(path, `${JSON.stringify(run)}\n`);
    } catch {
        // a full or read-only disk must not fail the tests that ran
    }
};

/** The runs kept in `dir` since `since`, oldest first; a line cut short is skipped. */
export const keptRuns = (dir: string, since: number): RunRecord[] => {
    let names: string[];
    try {
        names = readdirSync(dir).filter((name) => HOUR_FILE.test(name));
    } catch {
        // nothing was ever recorded here
        return [];
    }
    const from = new Date(since).toISOString().slice(0, 13);
    return names
        .filter((name) => name.slice(0, 13) >= from)
        .flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n"))
        .flatMap((line) => {
            try {
                const run = JSON.parse(line) as RunRecord;
                return run.v === 1 && run.at >= since ? [run] : [];
            } catch {
                // the last line of a file being appended to, or the empty one after it
                return [];
            }
        })
        .toSorted((a, b) => a.at - b.at);
};
