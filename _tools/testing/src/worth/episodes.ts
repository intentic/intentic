import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { caseKey, type RunRecord, type TreeState } from "../suites/run-record.ts";
import type { Imports } from "./closure.ts";
import { digest } from "./coverage.ts";
import { caseId } from "./measure.ts";
import { isSource, isTestSupport } from "./subject.ts";
import type { Past } from "./verdicts.ts";

// WHAT A FAILURE TURNED OUT TO BE, read off the record of runs (../suites/run-record.ts): the last run a case failed in,
// the next it passed in, and what changed between the two trees. Nobody is asked, and the same record always answers the
// same.

export type Ending =
    /** The code the test loads was changed and the test was not: it had found something. */
    | "caught"
    /** That code went back to what it was before: a mistake taken back, or a break made on purpose to see the test fail. */
    | "undone"
    /** Only the test was changed: the code was right. */
    | "false alarm"
    /** Both changed, which could be either. */
    | "both changed"
    /** Nothing changed that the test could have seen: it fails some of the time. */
    | "flaky"
    /** The test was written or edited in the same piece of work, and failed on its way to passing. */
    | "in the making"
    /** Something changed in its package or far down its imports, and nothing says that was it. */
    | "unexplained";

export interface Episode {
    readonly id: string;
    readonly repo: string;
    /** The package's directory, and the test file and case in it. */
    readonly dir: string;
    readonly file: string;
    readonly name: string;
    readonly by: string;
    readonly failedAt: number;
    readonly passedAt: number;
    readonly ending: Ending;
    /** The files whose change ended it, from the repository's top. */
    readonly fixedIn: readonly string[];
}

/** One run as this reads it: where it ran, and what it says of a case. */
export interface Run {
    readonly at: number;
    readonly repo: string;
    readonly by: string;
    readonly tree: TreeState;
    readonly failures: readonly { readonly dir: string; readonly file: string; readonly name: string }[];
    readonly passed: (dir: string, file: string, name: string) => boolean;
}

export const runOf = (record: RunRecord): Run => {
    const passing = new Map(Object.entries(record.files).map(([file, { passed }]) => [file, new Set(passed.split(" "))]));
    return {
        at: record.at,
        repo: record.repo,
        by: record.by ?? "a terminal",
        tree: { base: record.base, changed: record.changed },
        failures: Object.entries(record.files).flatMap(([file, { failed }]) => failed.map((name) => ({ dir: record.dir, file, name }))),
        passed: (dir, file, name) => dir === record.dir && passing.get(file)?.has(caseKey(name)) === true,
    };
};

// How near a changed file must be, in imports, to be what the test was failing about. A daemon test loads hundreds of
// files, one of which nearly every change touches.
const NEAR = 3;
const FIXED_IN = 6;

/** What differs between two commits: each path with its blob in the first and the second, "" where there is none. */
export type CommitDiff = (from: string, to: string) => ReadonlyMap<string, readonly [string, string]> | undefined;

const GONE = /^0+$/u;
export const commitDiff = (top: string): CommitDiff => {
    const known = new Map<string, ReadonlyMap<string, readonly [string, string]> | undefined>();
    return (from, to) => {
        const key = `${from} ${to}`;
        if (from === to) {
            return new Map();
        }
        if (!known.has(key)) {
            try {
                const out = execFileSync("git", ["diff", "--raw", "--abbrev=12", "--no-renames", "-z", from, to, "--"], {
                    cwd: top,
                    encoding: "utf8",
                    maxBuffer: 256 * 1024 * 1024,
                    stdio: ["ignore", "pipe", "ignore"],
                });
                const fields = out.split("\0");
                const paths = new Map<string, readonly [string, string]>();
                for (let index = 0; index + 1 < fields.length; index += 2) {
                    const [, , before = "", after = ""] = fields[index]?.split(" ") ?? [];
                    paths.set(fields[index + 1] ?? "", [GONE.test(before) ? "" : before, GONE.test(after) ? "" : after]);
                }
                known.set(key, paths);
            } catch {
                // a commit this clone does not have: the two trees cannot be compared
                known.set(key, undefined);
            }
        }
        return known.get(key);
    };
};

/** The paths whose content differs between two trees; undefined where a commit is missing. */
const changedBetween = (from: TreeState, to: TreeState, diff: CommitDiff): string[] | undefined => {
    const bases = diff(from.base, to.base);
    if (bases === undefined) {
        return undefined;
    }
    const paths = new Set([...Object.keys(from.changed), ...Object.keys(to.changed), ...bases.keys()]);
    return [...paths].filter((path) => {
        const [before, after] = bases.get(path) ?? [undefined, undefined];
        // Where neither work touched it and the bases agree, both sides are undefined.
        return (from.changed[path] ?? before) !== (to.changed[path] ?? after);
    });
};

interface Context {
    readonly top: string;
    readonly imports: Imports;
    readonly diff: CommitDiff;
}

const endingOf = (
    test: { path: string; dir: string },
    failed: TreeState,
    passed: TreeState,
    before: TreeState | undefined,
    { top, imports, diff }: Context,
): Pick<Episode, "ending" | "fixedIn"> => {
    if (failed.changed[test.path] !== undefined) {
        return { ending: "in the making", fixedIn: [] };
    }
    const changed = changedBetween(failed, passed, diff);
    if (changed === undefined) {
        return { ending: "unexplained", fixedIn: [] };
    }
    if (changed.length === 0) {
        return { ending: "flaky", fixedIn: [] };
    }
    const there = existsSync(join(top, test.path));
    const nearby = imports.within(join(top, test.path), NEAR);
    // A test deleted since has no imports left to read: its own package is as near as can be told.
    const near = changed.filter((path) => (there ? nearby.has(join(top, path)) : path.startsWith(`${test.dir}/`)));
    const code = near.filter(isSource);
    const testChanged = changed.includes(test.path) || near.some(isTestSupport);
    // On a line where many land their work, the change that ends a failure is one to a file that began it.
    const began = before === undefined || code.length === 0 ? undefined : changedBetween(before, failed, diff);
    const fixed = began === undefined ? code : code.filter((path) => began.includes(path));
    const fixedIn = (testChanged && fixed.length === 0 ? [test.path] : fixed).slice(0, FIXED_IN);
    if (fixed.length > 0) {
        const undone = !testChanged && Object.keys(failed.changed).length > 0 && fixed.every((path) => passed.changed[path] === undefined);
        return { ending: testChanged ? "both changed" : undone ? "undone" : "caught", fixedIn };
    }
    if (testChanged) {
        return { ending: "false alarm", fixedIn };
    }
    // Some tests read files they do not import, nearly always their own package's.
    const loads = imports.within(join(top, test.path));
    const seen = changed.some((path) => path.startsWith(`${test.dir}/`) || loads.has(join(top, path)));
    return { ending: seen ? "unexplained" : "flaky", fixedIn };
};

interface Open {
    readonly first: Run;
    readonly last: Run;
    /** The last run it passed in before. */
    readonly before: Run | undefined;
}

/** Every failure in one line of runs that a later run ended, oldest first. */
const endedIn = (runs: readonly Run[], context: Context): Episode[] => {
    const open = new Map<string, Open & { readonly dir: string; readonly file: string; readonly name: string }>();
    const ended: Episode[] = [];
    runs.forEach((run, index) => {
        for (const [key, { first, last, before, dir, file, name }] of open) {
            if (run.passed(dir, file, name)) {
                open.delete(key);
                const path = join(dir, file);
                ended.push({
                    id: digest([run.repo, path, name, run.by, String(first.at)]).slice(0, 16),
                    repo: run.repo,
                    dir,
                    file,
                    name,
                    by: run.by,
                    failedAt: first.at,
                    passedAt: run.at,
                    ...endingOf(
                        {
                            path,
                            dir,
                        },
                        last.tree,
                        run.tree,
                        before?.tree,
                        context,
                    ),
                });
            }
        }
        for (const failure of run.failures) {
            const key = `${failure.dir}/${failure.file}\0${failure.name}`;
            const known = open.get(key);
            const before =
                known === undefined ? runs.slice(0, index).findLast((each) => each.passed(failure.dir, failure.file, failure.name)) : known.before;
            open.set(key, { ...failure, first: known?.first ?? run, last: run, before });
        }
    });
    return ended;
};

/** Every failure that ended, over all conversations and CI, each followed on its own. */
export const episodesOf = (runs: readonly Run[], context: Context): Episode[] =>
    [...Map.groupBy(runs, ({ repo, by }) => `${repo}\0${by}`).values()]
        .flatMap((line) =>
            endedIn(
                line.toSorted((a, b) => a.at - b.at),
                context,
            ),
        )
        .toSorted((a, b) => a.failedAt - b.failedAt || (a.id < b.id ? -1 : 1));

/** The episodes kept in `path`: the runs themselves go after 30 days, what they showed does not. */
const keptEpisodes = (path: string): Episode[] =>
    existsSync(path)
        ? readFileSync(path, "utf8")
              .split("\n")
              .filter((line) => line !== "")
              .map((line) => JSON.parse(line) as Episode)
        : [];

/** Adds what is new to `path`, and answers with all there is. */
export const keepEpisodes = (path: string, found: readonly Episode[]): Episode[] => {
    const kept = keptEpisodes(path);
    const known = new Set(kept.map(({ id }) => id));
    const added = found.filter(({ id }) => !known.has(id));
    if (added.length > 0) {
        mkdirSync(dirname(path), { recursive: true });
        appendFileSync(path, added.map((each) => `${JSON.stringify(each)}\n`).join(""));
    }
    return [...kept, ...added];
};

/** What the episodes say of each case of one package, under the ids the fault check uses. */
export const pastOf = (episodes: readonly Episode[], dir: string): Map<string, Past> => {
    const count = (found: readonly Episode[], ending: Ending): number => found.filter((each) => each.ending === ending).length;
    return new Map(
        [
            ...Map.groupBy(
                episodes.filter((each) => each.dir === dir),
                ({ file, name }) => caseId(file, name),
            ),
        ].map(([id, found]) => [id, { caught: count(found, "caught"), falseAlarms: count(found, "false alarm"), flakes: count(found, "flaky") }]),
    );
};
