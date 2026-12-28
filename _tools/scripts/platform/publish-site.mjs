#!/usr/bin/env node
// Publishes intentic.dev without Cloudflare's build minutes, by one press: the `site-publish` job of .intentic/run.json,
// run from the Apps view. It starts the workflow that builds the site on GitHub and uploads it
// (.github/workflows/site-publish.yml) on main as it is now, follows that run, and ends as it ended.
//
// It holds no credential of its own. The Apps view hands a job this sandbox's address and a token for it, and the daemon
// starts the run through the GitHub connection the Pipelines board uses. An agent's shell has neither: there it is
// `gh workflow run site-publish.yml`.
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const PROJECT = "intentic/intentic";
const WORKFLOW_FILE = "site-publish.yml";
// The workflow's `name:`, which is all a listed run says of it.
export const WORKFLOW_NAME = "Publish the site";
const WORKFLOW_PAGE = `https://github.com/${PROJECT}/actions/workflows/${WORKFLOW_FILE}`;

const APPEARS_WITHIN_MS = 90_000;
const APPEARS_POLL_MS = 3_000;
const FOLLOW_POLL_MS = 15_000;
// The workflow's own timeout is 45 minutes, and it can wait behind another publish first.
const FOLLOW_MAX_MS = 100 * 60_000;
// A daemon restarting or GitHub hiccuping while the run goes on is waited out; this many in a row is not a hiccup.
const POLL_FAILURES_MAX = 8;

const daemonOf = (env, fetchFn) => {
    const { INTENTIC_DAEMON: address, INTENTIC_PANEL_TOKEN: token, INTENTIC_RUN_REPO: repo } = env;
    if (!address || !token || !repo) {
        throw new Error(
            `this shell cannot start it: press Run on site-publish in Apps (a sandbox older than this job has to be updated first), or Run workflow on ${WORKFLOW_PAGE}`,
        );
    }
    return async (path, input) => {
        const response = await fetchFn(`${address}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-intentic-panel": token },
            body: JSON.stringify({ repo, ...input }),
        });
        const text = await response.text();
        if (!response.ok) {
            let said = text;
            try {
                said = JSON.parse(text).message ?? text;
            } catch {
                // Not the daemon's own words: said as it came.
            }
            throw new Error(`the sandbox answered ${response.status}: ${said.slice(0, 300)}`);
        }
        return JSON.parse(text);
    };
};

// The newest run of the workflow, which is what a start names it by. The sandbox lists the repository's last hundred runs
// of anything, a day or two here, so an older one is read off GitHub, which answers anybody for a public repository.
const newestRunId = async (daemon, fetchFn) => {
    const { runs } = await daemon("/ci/runs/list", { limit: 100 });
    const listed = runs.find((run) => run.workflow === WORKFLOW_NAME && run.branch === "main");
    if (listed !== undefined) {
        return listed.runId;
    }
    const response = await fetchFn(`https://api.github.com/repos/${PROJECT}/actions/workflows/${WORKFLOW_FILE}/runs?branch=main&per_page=1`, {
        headers: { accept: "application/vnd.github+json" },
    });
    if (!response.ok) {
        throw new Error(`GitHub would not say which run was the last (${response.status}): press Run workflow on ${WORKFLOW_PAGE}`);
    }
    const id = (await response.json()).workflow_runs?.[0]?.id;
    if (id === undefined) {
        throw new Error(`the workflow has never run on main: start it once with Run workflow on ${WORKFLOW_PAGE}`);
    }
    return id;
};

export const publishSite = async ({ env, fetchFn = fetch, say = console.log, sleep = delay, now = Date.now }) => {
    const daemon = daemonOf(env, fetchFn);
    const before = await newestRunId(daemon, fetchFn);
    await daemon("/ci/runs/dispatch", { runId: before });
    say("asked GitHub to build and publish the site from main");

    // GitHub answers a start without saying which run it made: it is the first by hand with a higher id.
    let run;
    for (const until = now() + APPEARS_WITHIN_MS; run === undefined; ) {
        if (now() > until) {
            throw new Error(`GitHub took the start but shows no run yet: look on ${WORKFLOW_PAGE}`);
        }
        await sleep(APPEARS_POLL_MS);
        const { runs } = await daemon("/ci/runs/list", { limit: 30 });
        run = runs.find((entry) => entry.workflow === WORKFLOW_NAME && entry.trigger === "workflow_dispatch" && entry.runId > before);
    }
    const from = run.sha.slice(0, 7);
    say(`building ${from}: ${run.url}`);
    say("about ten minutes; stopping this leaves the run going on GitHub");

    let failures = 0;
    let shown = run.status;
    for (const until = now() + FOLLOW_MAX_MS; run.status === "queued" || run.status === "running"; ) {
        if (now() > until) {
            throw new Error(`still going after ${FOLLOW_MAX_MS / 60_000} minutes: ${run.url}`);
        }
        await sleep(FOLLOW_POLL_MS);
        try {
            ({ run } = await daemon("/ci/runs/run", { runId: run.runId }));
            failures = 0;
        } catch (error) {
            failures += 1;
            if (failures >= POLL_FAILURES_MAX) {
                throw new Error(`lost sight of the run, which may still be going (${error.message}): ${run.url}`, { cause: error });
            }
        }
        if (run.status !== shown) {
            shown = run.status;
            say(shown);
        }
    }
    if (run.status === "success") {
        return `intentic.dev is published from ${from}`;
    }
    const { steps } = await daemon("/ci/runs/failed-steps", { runId: run.runId }).catch(() => ({ steps: [] }));
    const at = steps.flatMap((job) => job.steps ?? []).join(", ");
    throw new Error(`${run.status}${at === "" ? "" : ` at "${at}"`}, so the site is not known to have changed: ${run.url}`);
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        // The last line is what the job's row says.
        console.log(await publishSite({ env: process.env }));
    } catch (error) {
        console.log(`not published: ${error.message}`);
        process.exit(1);
    }
}
