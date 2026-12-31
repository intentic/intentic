import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { MANUAL_NAME } from "../../../constants/src/test-suites.mjs";
import { type BaseView, baseView, type Change, changeSince, mountsInside, planView } from "../suites/base-view.ts";
import type { Imports } from "./closure.ts";
import { covers, digest } from "./coverage.ts";
import type { Fault } from "./faults.ts";
import { type Limits, measure, type Noticer, type Subject, whoNotices } from "./measure.ts";
import { type Asked, isSource, stemOf, surroundings, testsReaching } from "./subject.ts";
import type { Bench } from "./trial.ts";

// WHAT A CLEANUP LOST. The tests it rewrote or deleted are run as they were, on the code as it was, and every fault they
// noticed is put to the tests there are now. The ones nobody notices any more are the answer; that a suite is green, or
// that its lines are still covered, says nothing about them.

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const GIT_LIMIT_MS = 60_000;

export interface Lost {
    /** As it stands in the current source. */
    readonly fault: Fault;
    /** Who noticed it before. */
    readonly before: readonly Noticer[];
    /** How many of the current tests that run the line were asked, and how many there are. */
    readonly asked: number;
    readonly covering: number;
}

export interface Comparison {
    readonly dir: string;
    /** The test files compared: changed or deleted since. */
    readonly tests: readonly string[];
    /** Those that no longer run as they were, whole or in part, whose loss cannot be told. */
    readonly unfit: readonly string[];
    /** Faults the old tests noticed, and those of them still in the code. */
    readonly noticedBefore: number;
    readonly stillThere: number;
    readonly lost: readonly Lost[];
    /** Faults time did not reach, before and now. */
    readonly notReached: number;
    /** Why it could not be compared. */
    readonly problem?: string | undefined;
}

const NOTHING = { unfit: [], noticedBefore: 0, stillThere: 0, lost: [], notReached: 0 };

const git = (top: string, args: readonly string[]): string =>
    execFileSync("git", [...args], { cwd: top, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });

const under = (path: string, folders: readonly string[]): boolean => folders.some((folder) => path === folder || path.startsWith(`${folder}/`));

interface Task {
    readonly top: string;
    readonly commit: string;
    /** The package, and the paths in it the comparison is of. */
    readonly asked: Asked;
    /** Whether those paths were named, or are only where the changed tests are. */
    readonly named: boolean;
    readonly setup?: string | undefined;
    readonly bench: Bench;
    readonly store: string;
    readonly imports: Imports;
    readonly limits: Limits;
}

// Under a folder that was named, or beside a file that was and named after it.
const isOf = (test: string, paths: readonly string[]): boolean =>
    under(test, paths) || paths.some((path) => dirname(path) === dirname(test) && stemOf(path) === stemOf(test));

/** The test files of `paths` (all when there are none) that were changed or deleted since `commit`. */
export const changedTests = (top: string, commit: string, paths: readonly string[]): string[] => {
    const { modified, removed } = changeSince(top, commit, GIT_LIMIT_MS);
    return [...modified, ...removed]
        .filter((path) => TEST_FILE.test(path) && !MANUAL_NAME.test(path) && (paths.length === 0 || isOf(path, paths)))
        .toSorted();
};

// Where nobody named the sources, the ones the old tests import themselves: what they were written about.
const sourcesBefore = ({ top, commit, asked, named, imports }: Task, tests: readonly string[]): Map<string, string> => {
    const there = git(top, ["ls-tree", "-r", "--name-only", commit, "--", ...(named ? asked.within : [asked.dir])])
        .split("\n")
        .filter(isSource);
    const wanted = named
        ? undefined
        : new Set(tests.flatMap((path) => imports.from(join(top, path), git(top, ["show", `${commit}:${path}`]))).map((path) => relative(top, path)));
    return new Map(there.filter((path) => wanted?.has(path) !== false).map((path) => [path, git(top, ["show", `${commit}:${path}`])]));
};

// What runs the tests is today's, whichever tests it runs.
const RUNNER = /^_tools\/testing\/src\/worth\//u;

// A file deleted since from beside a package's node_modules, or with its whole package, cannot be put back where it was. An
// old test that loads one does not run, and is named as such.
const layable = (top: string, all: Change): Change => {
    const past = (paths: readonly string[]): string[] => paths.filter((path) => !RUNNER.test(path));
    const change = { added: past(all.added), modified: past(all.modified), removed: past(all.removed) };
    const missing = new Set(
        planView(change, mountsInside(top, readFileSync("/proc/self/mountinfo", "utf8")), (path) => existsSync(join(top, path))).missing,
    );
    return { ...change, removed: change.removed.filter((path) => !missing.has(path)) };
};

interface HeldView {
    readonly wrap: readonly string[];
    readonly end: () => void;
}

// The tree as it was, laid out once and kept for every run inside it: a process that waits holds it open, and ends with
// this one, whose pipe it reads.
const holdOpen = async (view: BaseView, cwd: string): Promise<HeldView | undefined> => {
    const [program = "", ...args] = view.wrap;
    const holder = spawn(program, [...args, "cat"], { cwd, stdio: ["pipe", "ignore", "ignore"] });
    const until = Date.now() + GIT_LIMIT_MS;
    while (!view.ready() && holder.exitCode === null && Date.now() < until) {
        await sleep(50);
    }
    const end = (): void => {
        holder.stdin.end();
        holder.kill();
    };
    if (holder.exitCode !== null || !view.ready()) {
        end();
        return undefined;
    }
    return { wrap: ["nsenter", `--mount=/proc/${String(holder.pid)}/ns/mnt`, "--"], end };
};

const compared = async (task: Task, tests: readonly string[], wrap: readonly string[]): Promise<Comparison> => {
    const { top, commit, asked, bench, store, imports, limits } = task;
    const around = surroundings(top, asked.dir, imports);
    const before: Subject = {
        top,
        store,
        bench: { ...bench, wrap },
        tests: tests.map((path) => ({ file: relative(asked.dir, path), own: true, key: digest(["before", commit, around, path]) })),
        sources: sourcesBefore(task, tests),
    };
    limits.say(`${asked.dir}: ${String(tests.length)} test files as they were at ${commit.slice(0, 10)}`);
    const was = await measure(before, limits);
    const noticed = new Map(was.tried.filter((tried) => tried.noticed.length > 0).map((tried) => [tried.fault.id, tried]));
    const sources = [...before.sources.keys()].filter((path) => existsSync(join(top, path)));
    const after: Subject = {
        top,
        store,
        bench,
        tests: testsReaching(top, { ...asked, sources }, imports),
        sources: new Map(sources.map((path) => [path, readFileSync(join(top, path), "utf8")])),
        wanted: ({ id }) => noticed.has(id),
    };
    limits.say(`${asked.dir}: the ${String(noticed.size)} faults they noticed, against the tests there are now`);
    const now = await measure(after, limits);
    const lost: Lost[] = [];
    for (const { fault, state, noticed: by, asked: askedNow, covering } of now.tried) {
        const old = noticed.get(fault.id);
        if (old === undefined || state === "not reached" || by.length > 0) {
            continue;
        }
        // Both sides once more: a test that failed for reasons of its own, then or now, is no loss.
        const again = await whoNotices(
            before,
            old.fault,
            was.tests.filter((test) => covers(test, old.fault.path, old.fault.line)),
        );
        const still = await whoNotices(
            after,
            fault,
            now.tests.filter((test) => covers(test, fault.path, fault.line)),
        );
        if (again.noticed.length > 0 && still.noticed.length === 0) {
            lost.push({ fault, before: again.noticed, asked: askedNow, covering });
        }
    }
    return {
        dir: asked.dir,
        tests,
        unfit: was.tests.filter(({ unfit }) => unfit.length > 0).map(({ file, unfit }) => `${file}: ${unfit.slice(0, 3).join("; ")}`),
        noticedBefore: noticed.size,
        stillThere: now.tried.length,
        lost,
        notReached: [...was.tried, ...now.tried].filter(({ state }) => state === "not reached").length,
    };
};

export const compareWith = async (task: Task): Promise<Comparison> => {
    const { top, commit, asked, setup, bench } = task;
    const tests = changedTests(top, commit, task.named ? asked.within : [asked.dir]);
    const nothing = { ...NOTHING, dir: asked.dir, tests };
    if (tests.length === 0) {
        return nothing;
    }
    const change = layable(top, changeSince(top, commit, GIT_LIMIT_MS));
    const view = baseView({
        top,
        commit,
        change,
        cwd: join(top, asked.dir),
        dir: mkdtempSync(join(bench.tmp, "base-")),
        setup,
        limitMs: GIT_LIMIT_MS,
    });
    const held = view === undefined ? undefined : await holdOpen(view, join(top, asked.dir));
    if (held === undefined) {
        return { ...nothing, problem: "the tree as it was cannot be laid out here" };
    }
    try {
        return await compared(task, tests, held.wrap);
    } finally {
        held.end();
    }
};
