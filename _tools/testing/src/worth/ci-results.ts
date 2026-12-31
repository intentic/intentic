import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { packages } from "../../../checks/lib/repo.mjs";
import { junitFile } from "../../../scripts/verify/failure-units.mjs";
import { caseKey, type FileResult, resultsOf } from "../suites/run-record.ts";
import { save } from "./coverage.ts";
import type { Run } from "./episodes.ts";
import { pool } from "./pool.ts";

// CI's own record of runs on main: it keeps each run's JUnit reports for 30 days (.github/workflows/verify.yml). Only the
// runs that failed are fetched, once each; what passed is known from the run being green.

const WORKFLOW = "ci.yml";
const PER_PAGE = 100;
const MOST_PAGES = 10;
// Fetches going on together: a month is a few hundred runs, of six reports each.
const AT_ONCE = 6;
const REPORTS = /^test-results-.*-(\d+)$/u;

export interface GitHub {
    readonly api: string;
    readonly token: string;
    /** `owner/name`. */
    readonly slug: string;
}

/** Where to ask, from the environment and the checkout's remote; undefined where either says nothing. */
export const gitHubOf = (top: string, env: NodeJS.ProcessEnv = process.env): GitHub | undefined => {
    const token = env["GITHUB_TOKEN"] ?? env["GH_TOKEN"] ?? env["GITHUB_TOKEN_GITHUB"];
    const api = env["GITHUB_API_URL"] ?? env["GITHUB_API_URL_GITHUB"] ?? "https://api.github.com";
    try {
        const remote = execFileSync("git", ["remote", "get-url", "origin"], {
            cwd: top,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        const slug = /([^/:]+\/[^/]+?)(?:\.git)?$/u.exec(remote)?.[1];
        return token === undefined || token === "" || slug === undefined ? undefined : { api, token, slug };
    } catch {
        // a checkout with no remote
        return undefined;
    }
};

const ask = async ({ api, token }: GitHub, path: string): Promise<Response> => {
    const url = path.startsWith("http") ? path : `${api}${path}`;
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" } });
    if (!response.ok) {
        throw new Error(`GitHub answered ${String(response.status)} for ${path}`);
    }
    return response;
};

interface CiRun {
    readonly id: number;
    readonly head_sha: string;
    readonly run_attempt: number;
    readonly conclusion: string;
    readonly run_started_at: string;
    readonly created_at: string;
}

const runsSince = async (github: GitHub, since: number): Promise<CiRun[]> => {
    const found: CiRun[] = [];
    for (let page = 1; page <= MOST_PAGES; page += 1) {
        const query = `branch=main&status=completed&per_page=${String(PER_PAGE)}&page=${String(page)}&created=%3E%3D${new Date(since).toISOString().slice(0, 10)}`;
        const { workflow_runs: runs } = (await (await ask(github, `/repos/${github.slug}/actions/workflows/${WORKFLOW}/runs?${query}`)).json()) as {
            workflow_runs: CiRun[];
        };
        found.push(...runs);
        if (runs.length < PER_PAGE) {
            break;
        }
    }
    return found;
};

// Which package a report is of: a report's name is the package's, made safe for a file.
const dirOfReport = new Map(
    packages.flatMap(({ name, pkg }) => ["unit", "integration"].map((kind) => [basename(junitFile("", pkg.name, kind)), name] as const)),
);

/** One attempt's results: package directory, then test file. */
type Attempt = Record<string, Record<string, FileResult>>;

const unpack = (zip: Buffer): Attempt => {
    const dir = mkdtempSync(join(tmpdir(), "ci-results-"));
    try {
        const archive = join(dir, "reports.zip");
        const out = join(dir, "reports");
        writeFileSync(archive, zip);
        mkdirSync(out);
        // Every report is a file at the top of the archive; `-j` keeps it there whatever its name says.
        execFileSync("unzip", ["-q", "-j", "-o", archive, "*.xml", "-d", out], { stdio: "ignore" });
        const attempt: Attempt = {};
        for (const name of readdirSync(out)) {
            const owner = dirOfReport.get(name);
            if (owner !== undefined) {
                attempt[owner] = { ...attempt[owner], ...resultsOf(readFileSync(join(out, name), "utf8")) };
            }
        }
        return attempt;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
};

const attemptsOf = async (github: GitHub, run: CiRun, store: string): Promise<Map<number, Attempt>> => {
    const kept = join(store, "ci", `${String(run.id)}-${String(run.run_attempt)}.json`);
    try {
        return new Map(JSON.parse(readFileSync(kept, "utf8")) as [number, Attempt][]);
    } catch {
        // not fetched yet
    }
    const { artifacts } = (await (
        await ask(github, `/repos/${github.slug}/actions/runs/${String(run.id)}/artifacts?per_page=${String(PER_PAGE)}`)
    ).json()) as {
        artifacts: { name: string; expired: boolean; archive_download_url: string }[];
    };
    const attempts = new Map<number, Attempt>();
    for (const { name, expired, archive_download_url: url } of artifacts) {
        const attempt = Number(REPORTS.exec(name)?.[1]);
        if (!expired && Number.isInteger(attempt)) {
            const results = unpack(Buffer.from(await (await ask(github, new URL(url).pathname)).arrayBuffer()));
            attempts.set(attempt, { ...attempts.get(attempt), ...results });
        }
    }
    save(kept, JSON.stringify([...attempts]));
    return attempts;
};

const failuresOf = (attempt: Attempt): Run["failures"] =>
    Object.entries(attempt).flatMap(([dir, files]) =>
        Object.entries(files).flatMap(([file, { failed }]) => failed.map((name) => ({ dir, file, name }))),
    );

/** Main's runs on CI since `since`, as the record of runs has them. */
export const ciRuns = async (
    github: GitHub,
    options: { since: number; store: string; repo: string; say: (line: string) => void },
): Promise<Run[]> => {
    const { since, store, repo, say } = options;
    const runs: Run[] = [];
    const listed = await runsSince(github, since);
    const fetched = new Map<number, Map<number, Attempt>>();
    await pool(
        listed.filter(({ conclusion, run_attempt }) => conclusion !== "success" || run_attempt > 1),
        AT_ONCE,
        async (run) => {
            try {
                fetched.set(run.id, await attemptsOf(github, run, store));
            } catch (error) {
                say(`CI run ${String(run.id)} left out: ${error instanceof Error ? error.message : String(error)}`);
            }
        },
    );
    for (const run of listed) {
        const common = { repo, by: "CI on main", tree: { base: run.head_sha, changed: {} } };
        const at = Date.parse(run.created_at);
        for (const [number, attempt] of fetched.get(run.id) ?? []) {
            const passed = (dir: string, file: string, name: string): boolean =>
                attempt[dir]?.[file]?.passed.split(" ").includes(caseKey(name)) === true;
            runs.push({ ...common, at: at + number, failures: failuresOf(attempt), passed });
        }
        if (run.conclusion === "success") {
            // After every attempt of its own that was not.
            runs.push({ ...common, at: at + run.run_attempt + 1, failures: [], passed: () => true });
        }
    }
    return runs;
};
