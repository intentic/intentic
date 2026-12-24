#!/usr/bin/env node
// WHAT EACH CHECK ON MAIN COMPARES AGAINST: the last commit it passed at, not the commit before the push. Main's pushes
// queue one deep (ci.yml's `checks`), so a push can be replaced by a newer one before anything measured it, and a check
// that fails is not run again by a push that leaves its files alone. Compared with the previous push, both were changes
// no run ever answered for: over 2026-12-17..24 a platform change stayed undeployed past a passing run up to seven times.
//
// A CHECK EACH, rather than the last run that passed throughout. One failing suite would otherwise make every other
// check run on every push until it was fixed: replayed over that week, ci-desktop would have been rebuilt 57 times
// instead of 4.
//
// A run counts for a check when the jobs that prove it succeeded there, whatever the rest of the run did and even while
// it is still going. A push's run that passed counts for all of them: what it skipped had not moved. A skip in any
// other run proves nothing and is passed over, which only makes the range longer, never shorter.
//
//   node _tools/scripts/ci/passed-bases.mjs --before <sha>      # {"desktop": "<sha>", …} on stdout, reasons on stderr
//
// GITHUB_TOKEN (actions: read), GITHUB_REPOSITORY, GITHUB_API_URL, GITHUB_SHA and GITHUB_RUN_ID come from the workflow.
// When GitHub does not answer, every check gets `--before`, with a warning: a narrower comparison beats no CI.
import { pathToFileURL } from "node:url";

// affected.mjs's triggers, then the two jobs that compare commits themselves. Each value lists the ways to prove it, and
// a way is the jobs that must all have succeeded. Names are GitHub's, without the `checks / ` of the workflow that holds
// them. A deploy is proved by the deploy, so a failed one is tried again by the next push.
export const PROOF = {
    desktop: [["desktop-check"]],
    ic: [["ic-check"]],
    blood: [["blood-check"]],
    // A release publishes the same images, and then `images` stands down.
    images: [["images-merge"], ["release / publish"]],
    platform: [["images-platform"]],
    "local-face": [["local-face"]],
    signin: [["e2e-platform"]],
    advisories: [["advisories"]],
    "devices-windows": [["devices-windows"]],
    "agents-aot": [["agents-aot"]],
    "ci-base-changed": [["ci-base"]],
    "ci-desktop-changed": [["ci-desktop"]],
    // Its own answer and never the deploy's: a deploy that failed half-way may already have applied a migration, which
    // must stay as it is from the moment this check first passed it.
    migrations: [["migrations"]],
    preflight: [["preflight"]],
};

// How many of main's runs are looked through. The longest stretch without a passing one that week was 25.
export const LOOK_BACK = 40;

const CALLER = /^checks \/ /;

/**
 * Each check's base, from main's runs, newest first. `jobsOf` answers a run's jobs and is asked only of the runs that
 * need it. A check nothing proves gets the oldest run looked at, since a base that far back leaves out less than any
 * other known one.
 */
export const passedBases = async ({ runs, jobsOf, before }) => {
    const bases = {};
    const open = new Set(Object.keys(PROOF));
    const settle = (check, sha) => {
        bases[check] = sha;
        open.delete(check);
    };
    for (const run of runs) {
        if (open.size === 0) {
            break;
        }
        const allPassed = run.event === "push" && run.conclusion === "success";
        const passed = allPassed ? new Set() : new Set((await jobsOf(run)).filter((job) => job.conclusion === "success").map((job) => job.name.replace(CALLER, "")));
        for (const check of open) {
            if (allPassed || PROOF[check].some((way) => way.every((job) => passed.has(job)))) {
                settle(check, run.head_sha);
            }
        }
    }
    const unproved = [...open];
    for (const check of unproved) {
        settle(check, runs.at(-1)?.head_sha ?? before);
    }
    return { bases, unproved };
};

/**
 * Main's runs from before this one, newest first. By run id, which only grows, so a re-run of an old push never compares
 * itself with a later one. Another run of the same commit is left out: a commit has nothing to say against itself.
 */
export const earlierRuns = (runs, { runId, sha }) => runs.filter((run) => run.id < runId && run.head_sha !== sha).toSorted((a, b) => b.id - a.id).slice(0, LOOK_BACK);

const main = async () => {
    const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_API_URL: api = "https://api.github.com", GITHUB_SHA: sha, GITHUB_RUN_ID: runId } = process.env;
    const at = process.argv.indexOf("--before");
    const before = at === -1 ? "" : (process.argv[at + 1] ?? "");
    const get = async (path) => {
        for (let attempt = 1; ; attempt += 1) {
            const response = await fetch(`${api}/repos/${repo}${path}`, {
                headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
                signal: AbortSignal.timeout(20_000),
            });
            if (response.ok) {
                return response.json();
            }
            if (response.status < 500 || attempt === 3) {
                throw new Error(`GET ${path}: ${response.status} ${(await response.text()).slice(0, 200)}`);
            }
            await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
        }
    };
    try {
        const { workflow_runs: listed } = await get("/actions/workflows/ci.yml/runs?branch=main&per_page=100");
        const runs = earlierRuns(listed, { runId: Number(runId), sha });
        // One page: a run has about sixty jobs, and one left out only means a longer range.
        const jobsOf = async (run) => (await get(`/actions/runs/${run.id}/jobs?per_page=100`)).jobs;
        const { bases, unproved } = await passedBases({ runs, jobsOf, before });
        for (const [check, base] of Object.entries(bases)) {
            console.error(`${check}: compared with ${base.slice(0, 9)}${unproved.includes(check) ? `, the oldest of ${runs.length} runs, none of which passed it` : ", where it last passed"}`);
        }
        console.log(JSON.stringify(bases));
    } catch (error) {
        console.error(`::warning title=Compared with the previous push only::main's earlier runs could not be read (${String(error.message ?? error).replaceAll("\n", " ")}), so what a replaced push changed may go unmeasured`);
        console.log(JSON.stringify(Object.fromEntries(Object.keys(PROOF).map((check) => [check, before]))));
    }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    await main();
}
