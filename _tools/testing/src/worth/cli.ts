import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, homedir, setPriority, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { placeOf } from "../../../../_sandbox/output-cleaners/src/test-digest.mjs";
import { packages, root as top } from "../../../checks/lib/repo.mjs";
import { installedBun } from "../../../scripts/lib/installed-bun.mjs";
import { changeSince } from "../suites/base-view.ts";
import { keptRuns, RECORD_DIR } from "../suites/run-record.ts";
import { ciRuns, gitHubOf } from "./ci-results.ts";
import { readImports } from "./closure.ts";
import { changedTests, compareWith } from "./compare.ts";
import { commitDiff, type Episode, episodesOf, keepEpisodes, pastOf, runOf } from "./episodes.ts";
import type { Fault } from "./faults.ts";
import { type Limits, measure, type Measured, type Subject } from "./measure.ts";
import { changePage, comparisonPage, historyPage, type Page, testsPage } from "./report.ts";
import { sealProblem } from "./sealed.ts";
import { type Asked, askedFor, isSource, pruneStore, testsReaching } from "./subject.ts";
import type { Bench } from "./trial.ts";
import { verdictsOf } from "./verdicts.ts";
import { watchTrials } from "./watch.ts";

const USAGE = `pnpm tests:worth <path…>            break the code under the paths in small ways and see which tests notice
pnpm tests:worth --changed [path…]  only the lines changed since this work left main
pnpm tests:worth --against [path…]  what the tests changed or deleted since then noticed and nothing does now
pnpm tests:worth --history          what past failures turned out to be: real faults, false alarms, flaky tests

  --since <commit>   compare with this commit instead of where the work left main (--changed, --against)
  --minutes <n>      stop starting new faults after this long (10); the next run goes on from there
  --jobs <n>         how many run at once
  --days <n>         how far back --history reads (30)
  --out <folder>     where the page and its JSON go (.intentic/records/test-worth)`;

const OPTIONS = {
    changed: { type: "boolean" },
    against: { type: "boolean" },
    history: { type: "boolean" },
    help: { type: "boolean" },
    since: { type: "string" },
    minutes: { type: "string" },
    jobs: { type: "string" },
    days: { type: "string" },
    out: { type: "string" },
} as const;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const KEPT_DAYS = 30;
// Past this many at once a busy machine is the slower for it.
const MOST_JOBS = 8;

const say = (line: string): void => {
    process.stderr.write(`tests:worth: ${line}\n`);
};

const numberOf = (given: string | undefined, usual: number, name: string): number => {
    const number = given === undefined ? usual : Number(given);
    if (!Number.isFinite(number) || number <= 0) {
        throw new Error(`--${name} takes a number above 0, not ${given ?? ""}`);
    }
    return number;
};

const store = join(homedir(), ".cache", "intentic-test-worth");

// The workspace's records where there is a workspace around this checkout; this tool's own folder anywhere else.
const recordsDir = (): string => {
    for (let dir = top; dirname(dir) !== dir; dir = dirname(dir)) {
        const records = join(dir, ".intentic", "records");
        if (existsSync(records)) {
            return join(records, "test-worth");
        }
    }
    return join(store, "reports");
};

const baseOf = (given: string | undefined): string => {
    if (given !== undefined) {
        return execFileSync("git", ["rev-parse", "--verify", `${given}^{commit}`], { cwd: top, encoding: "utf8" }).trim();
    }
    const fork = placeOf(top)?.fork;
    if (fork === undefined) {
        throw new Error("cannot tell where this work left main: name the commit with --since");
    }
    return fork;
};

const HUNK = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/u;

/** The lines of each changed source that are new since `commit`; undefined for a file that is new as a whole. */
const changedLines = (commit: string, paths: readonly string[]): Map<string, readonly (readonly [number, number])[] | undefined> => {
    const { added, modified } = changeSince(top, commit);
    const wanted = (path: string): boolean =>
        isSource(path) &&
        packages.some(({ name }) => path.startsWith(`${name}/`)) &&
        (paths.length === 0 || paths.some((each) => path === each || path.startsWith(`${each}/`)));
    const linesOf = (path: string): (readonly [number, number])[] =>
        execFileSync("git", ["diff", "-U0", "--no-ext-diff", commit, "--", path], { cwd: top, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
            .split("\n")
            .flatMap((line) => {
                const [, from, count = "1"] = HUNK.exec(line) ?? [];
                return from === undefined ? [] : [[Number(from), Number(from) + Number(count) - 1] as const];
            });
    return new Map([
        ...added.filter(wanted).map((path) => [path, undefined] as const),
        ...modified.filter(wanted).map((path) => [path, linesOf(path)] as const),
    ]);
};

interface Session {
    readonly bench: (dir: string) => Bench;
    readonly limits: Limits;
    readonly paths: readonly string[];
    readonly commit: () => string;
    readonly episodes: () => readonly Episode[];
}

interface Result {
    readonly name: string;
    readonly page: Page;
    readonly data: unknown;
}

const slugOf = (paths: readonly string[]): string =>
    paths
        .join("+")
        .replaceAll(/[^\w.+-]+/gu, "-")
        .replaceAll(/^[-_]+|[-_]+$/gu, "")
        .slice(0, 80) || "all";

const manifestOf = (dir: string): { scripts?: Readonly<Record<string, string>> } =>
    JSON.parse(readFileSync(join(top, dir, "package.json"), "utf8")) as { scripts?: Readonly<Record<string, string>> };

const measured = async (session: Session, asked: Asked, wanted?: (fault: Fault) => boolean): Promise<Measured> => {
    const subject: Subject = {
        top,
        store,
        bench: session.bench(asked.dir),
        tests: testsReaching(top, asked, readImports()),
        sources: new Map(asked.sources.map((path) => [path, readFileSync(join(top, path), "utf8")])),
        wanted,
    };
    return await measure(subject, session.limits);
};

const testsOf = async (session: Session): Promise<Result[]> => {
    const results: Result[] = [];
    for (const asked of askedFor(top, session.paths)) {
        if (asked.sources.length === 0) {
            throw new Error(`no source to break under ${asked.within.join(", ")}`);
        }
        const found = await measured(session, asked);
        const imports = readImports();
        const within = new Set(asked.sources.map((path) => join(top, path)));
        const unfinished = new Set(found.tried.filter(({ state }) => state === "not reached").map(({ fault }) => fault.path));
        const byFile = new Map(found.tests.map((test) => [test.file, test]));
        const rows = verdictsOf(found, {
            past: pastOf(session.episodes(), asked.dir),
            reaches: (file) =>
                imports
                    .of(join(top, asked.dir, file))
                    .some((path) => !within.has(path) && isSource(relative(top, path)) && relative(top, path).startsWith(`${asked.dir}/`)),
            open: (file) => [...unfinished].some((path) => byFile.get(file)?.lines[path] !== undefined),
        });
        results.push({
            name: slugOf(asked.within),
            page: testsPage(`What the tests of ${asked.within.join(", ")} notice`, found, rows),
            data: { asked, rows, tried: found.tried },
        });
    }
    return results;
};

const changesOf = async (session: Session): Promise<Result[]> => {
    const commit = session.commit();
    const lines = changedLines(commit, session.paths);
    if (lines.size === 0) {
        say(`no source changed since ${commit.slice(0, 10)}`);
        return [];
    }
    const results: Result[] = [];
    for (const asked of askedFor(top, [...lines.keys()])) {
        const found = await measured(session, asked, ({ path, line }) => {
            const spans = lines.get(path);
            return spans === undefined || spans.some(([from, to]) => from <= line && line <= to);
        });
        results.push({
            name: `changed-${slugOf([asked.dir])}`,
            page: changePage(`What the tests notice of the change to ${asked.dir}`, found),
            data: { asked, tried: found.tried },
        });
    }
    return results;
};

const cleanupOf = async (session: Session): Promise<Result[]> => {
    const commit = session.commit();
    const tests = changedTests(top, commit, session.paths);
    if (tests.length === 0) {
        say(`no test was changed or deleted since ${commit.slice(0, 10)}`);
        return [];
    }
    const named = session.paths.length > 0;
    const compared = [];
    for (const asked of askedFor(top, named ? session.paths : tests)) {
        const { limits } = session;
        compared.push(
            await compareWith({
                top,
                commit,
                asked,
                named,
                setup: manifestOf(asked.dir).scripts?.["pretest"],
                bench: session.bench(asked.dir),
                store,
                imports: readImports(),
                limits,
            }),
        );
    }
    return [
        {
            name: `against-${commit.slice(0, 10)}-${slugOf(session.paths)}`,
            page: comparisonPage(`What the tests lost since ${commit.slice(0, 10)}`, compared),
            data: { commit, compared },
        },
    ];
};

const EPISODES = "episodes.jsonl";

// Reads the record of runs into the episodes that are kept for good, and answers with all of them.
const readHistory = async (out: string, days: number, withCi: boolean): Promise<{ episodes: Episode[]; runs: string }> => {
    const since = Date.now() - days * DAY_MS;
    const logs = process.env["INTENTIC_TERMINAL_LOGS_DIR"] ?? "";
    const here = logs === "" ? [] : keptRuns(join(logs, "..", RECORD_DIR), since).map(runOf);
    const repo = placeOf(top)?.repo ?? "";
    const github = withCi ? gitHubOf(top) : undefined;
    const ci = github === undefined ? [] : await ciRuns(github, { since, store, repo, say });
    const found = episodesOf(
        [...here, ...ci].filter((run) => run.repo === repo),
        { top, imports: readImports(), diff: commitDiff(top) },
    );
    const fromCi = !withCi
        ? ""
        : github === undefined
          ? "; CI's were not read, for want of a GitHub token"
          : ` and ${String(ci.length)} of CI's on main`;
    return {
        episodes: keepEpisodes(join(out, EPISODES), found),
        runs: `${String(here.length)} runs recorded here in the last ${String(days)} days${fromCi}.`,
    };
};

const write = (out: string, { name, page, data }: Result): void => {
    mkdirSync(out, { recursive: true });
    const path = join(out, name);
    writeFileSync(`${path}.md`, page.markdown);
    writeFileSync(`${path}.json`, `${JSON.stringify(data)}\n`);
    process.stdout.write(`${page.summary.join("\n")}\n${path}.md\n`);
};

export const main = async (args: readonly string[]): Promise<number> => {
    const { values, positionals } = parseArgs({ args: [...args], options: OPTIONS, allowPositionals: true });
    const modes = [values.changed, values.against, values.history].filter((mode) => mode === true).length;
    if (values.help === true || modes > 1 || (modes === 0 && positionals.length === 0)) {
        process.stdout.write(`${USAGE}\n`);
        return values.help === true ? 0 : 2;
    }
    const out = resolve(values.out ?? recordsDir());
    if (values.history === true) {
        const { episodes, runs } = await readHistory(out, numberOf(values.days, KEPT_DAYS, "days"), true);
        write(out, { name: "history", page: historyPage("What past test failures turned out to be", episodes, runs), data: episodes });
        return 0;
    }
    const paths = positionals.map((path) => relative(top, resolve(process.env["INIT_CWD"] ?? process.cwd(), path)));
    const tmp = mkdtempSync(join(tmpdir(), "test-worth-"));
    const watch = watchTrials();
    process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
        process.once(signal, () => process.exit(130));
    }
    try {
        const problem = sealProblem(tmp);
        if (problem !== undefined) {
            say(`${problem}, and broken code is not run outside a closed room`);
            return 2;
        }
        // Everything started below is as patient: this is never the work someone is waiting on.
        setPriority(10);
        pruneStore(store, KEPT_DAYS);
        const { episodes } = await readHistory(out, KEPT_DAYS, false);
        const session: Session = {
            paths,
            commit: () => baseOf(values.since),
            episodes: () => episodes,
            limits: {
                say,
                jobs: numberOf(values.jobs, Math.max(1, Math.min(MOST_JOBS, Math.floor(availableParallelism() / 3))), "jobs"),
                deadline: Date.now() + numberOf(values.minutes, 10, "minutes") * MINUTE_MS,
            },
            bench: (dir) => ({ bun: installedBun(join(top, dir)), cwd: join(top, dir), tmp, cache: join(store, "compiled"), watch }),
        };
        for (const result of await (values.changed === true ? changesOf(session) : values.against === true ? cleanupOf(session) : testsOf(session))) {
            write(out, result);
        }
        return 0;
    } finally {
        watch.end();
    }
};
