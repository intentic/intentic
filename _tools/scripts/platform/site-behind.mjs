#!/usr/bin/env node
// site-behind.yml, on each result Cloudflare leaves: when it did not build the newest change to the site, start
// site-publish.yml, which builds main's site on GitHub and uploads it. Without it every site change waits for a person once
// Cloudflare's monthly build minutes are gone: from 2026-12-27 its builds failed in the second they started, and each
// publish was by hand.
//
// Which commits change the site is Cloudflare's to say: its check run is on the head of every push it took for one, so its
// list of folders is not kept a second time here. It starts nothing while Cloudflare is still building or did build, since
// two builds finishing out of order would leave the older one live. The one upload it makes after a good Cloudflare build
// is the repair of exactly that: a publish of an older commit that finished after it, or is about to. A publish it starts
// beside one that is going waits its turn (site-publish.yml's concurrency group).
//
// GITHUB_TOKEN (actions: write, checks: read) and GITHUB_REPOSITORY come from the workflow. `--dry-run` says what it would
// do and starts nothing.
import { pathToFileURL } from "node:url";

const WORKFLOW_FILE = "site-publish.yml";
const CHECK_NAME = "Workers Builds: intentic";
// The GitHub App "Cloudflare Workers and Pages": nobody else's check of that name counts.
const CLOUDFLARE_APP_ID = 85455;
// A day or two of main each.
const HISTORY_PAGES_MAX = 5;
// A site that does not build fails here as it did at Cloudflare. A second try covers a runner that died; after that it is
// tried a few times a day, because what mends it may be a commit Cloudflare does not count as the site's.
const FAILURES_BEFORE_WAITING = 2;
const WAIT_AFTER_FAILURES_MS = 6 * 60 * 60_000;

const HISTORY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) { ref(qualifiedName: "refs/heads/main") { target { ... on Commit {
    history(first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { oid checkSuites(first: 1, filterBy: { appId: ${CLOUDFLARE_APP_ID}, checkName: "${CHECK_NAME}" }) { nodes {
        checkRuns(first: 1, filterBy: { checkName: "${CHECK_NAME}", checkType: LATEST }) { nodes { status conclusion completedAt } }
      } } }
    }
  } } } }
}`;

const short = (sha) => sha.slice(0, 9);

/**
 * `commits` is main, newest first, down to the newest one Cloudflare answered for: `{ sha, build }`, `build` its check run
 * or undefined. `runs` is site-publish.yml's runs on main.
 */
export const decide = ({ commits, runs, now }) => {
    const at = commits.findIndex(({ build }) => build !== undefined);
    if (at === -1) {
        return { publish: false, why: `Cloudflare has answered for none of main's last ${commits.length} commits` };
    }
    const { sha, build } = commits[at];
    if (build.status !== "COMPLETED") {
        return { publish: false, why: `Cloudflare is still building ${short(sha)}` };
    }

    const holding = new Set(commits.slice(0, at + 1).map((commit) => commit.sha));
    const holds = (run) => holding.has(run.head_sha);
    const going = runs.filter(({ status }) => status !== "completed");
    const published = runs.filter(({ conclusion }) => conclusion === "success");
    const publishing = going.find(holds);
    if (publishing !== undefined) {
        return { publish: false, why: `${short(sha)}, the newest change to the site, is being published: ${publishing.html_url}` };
    }
    const held = published.find(holds);
    if (held !== undefined) {
        return { publish: false, why: `${short(sha)}, the newest change to the site, was published from ${short(held.head_sha)}` };
    }

    let because;
    if (build.conclusion === "SUCCESS") {
        const over = going[0] ?? published.find((run) => Date.parse(run.updated_at) > Date.parse(build.completedAt));
        if (over === undefined) {
            return { publish: false, why: `Cloudflare built ${short(sha)}, the newest change to the site` };
        }
        because = `the publish of ${short(over.head_sha)} finishes after Cloudflare's build of the newer ${short(sha)} and replaces it`;
    } else if (build.conclusion === "FAILURE" || build.conclusion === "TIMED_OUT") {
        because = `Cloudflare did not build ${short(sha)}, the newest change to the site`;
    } else {
        return { publish: false, why: `Cloudflare's build of ${short(sha)} ended as ${build.conclusion}, which says nothing about the site` };
    }

    const failures = runs.filter((run) => holds(run) && run.conclusion !== "success");
    const until = Math.max(...failures.map((run) => Date.parse(run.updated_at))) + WAIT_AFTER_FAILURES_MS;
    if (failures.length >= FAILURES_BEFORE_WAITING && now < until) {
        return {
            publish: false,
            why: `${because}, but publishing it failed ${failures.length} times: not again before ${new Date(until).toISOString()}`,
        };
    }
    return { publish: true, why: because };
};

export const siteBehind = async ({ env, dryRun = false, fetchFn = fetch, now = Date.now }) => {
    const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_API_URL: api = "https://api.github.com" } = env;
    if (!token || !repo) {
        throw new Error("needs GITHUB_TOKEN and GITHUB_REPOSITORY");
    }
    const gh = async (path, body) => {
        const response = await fetchFn(`${api}${path}`, {
            method: body === undefined ? "GET" : "POST",
            headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            signal: AbortSignal.timeout(30_000),
        });
        const text = await response.text();
        if (!response.ok) {
            throw new Error(`${path}: ${response.status} ${text.slice(0, 300)}`);
        }
        return text === "" ? undefined : JSON.parse(text);
    };

    const [owner, name] = repo.split("/");
    const commits = [];
    let after = null;
    for (let page = 0; page < HISTORY_PAGES_MAX; page += 1) {
        const { data, errors } = await gh("/graphql", { query: HISTORY, variables: { owner, name, after } });
        const history = data?.repository?.ref?.target?.history;
        if (errors !== undefined || history === undefined) {
            throw new Error(`GitHub would not list main: ${JSON.stringify(errors ?? data).slice(0, 300)}`);
        }
        commits.push(...history.nodes.map(({ oid, checkSuites }) => ({ sha: oid, build: checkSuites.nodes[0]?.checkRuns.nodes[0] })));
        if (commits.some(({ build }) => build !== undefined) || !history.pageInfo.hasNextPage) {
            break;
        }
        after = history.pageInfo.endCursor;
    }

    const { workflow_runs: runs } = await gh(`/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?branch=main&per_page=50`);
    const decision = decide({ commits, runs, now: now() });
    if (decision.publish && !dryRun) {
        await gh(`/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`, { ref: "main" });
    }
    return decision;
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const dryRun = process.argv.includes("--dry-run");
    const { publish, why } = await siteBehind({ env: process.env, dryRun });
    console.log(`site-behind: ${why}${publish ? `: ${dryRun ? "would start" : "started"} ${WORKFLOW_FILE}` : ""}`);
}
