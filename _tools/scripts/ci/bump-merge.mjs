#!/usr/bin/env node
// Whether a bump workflow merges its own open pull request, and the merge itself. engines.yml and tools.yml each start
// with this on their one branch, before they work out the day's bump: a pull request opened one day is merged by the
// next day's run, once every check on its head is complete and green. Until 2026-12-21 both asked GitHub for
// auto-merge, which it refuses on a branch with no required check, so every bump waited for a person to press Merge.
// Requiring a check was the other way and was turned down: main would merge on that one check alone and refuse the
// pushes workflows make to it.
// The merge comes before the day's bump because the bump can force-push the branch, which starts its checks again.
// Three lists are read for the head commit: its check runs, its commit statuses and its workflow runs. The runs are
// read because a job behind a `needs` has no check run until the jobs before it finish, so between two jobs every check
// that exists can be green while CI is still going, and because a run parked at `action_required` (a pull request
// opened with GITHUB_TOKEN) has no job at all. A run must also have succeeded: the apps that report on every push
// (the Cloudflare build, code scanning) go green by themselves on a head this repository's CI never started on.
// Without `--merge` it only reads and says what it would do.
// A pull request that cannot merge as it stands, its checks failed or cancelled or the merge refused (a conflict with
// main), is said to be `stuck` in the step's outputs, and tools.yml then rebuilds the branch from main in the same run.
// Until 2026-12-22 it did not: #80 lost one check to a timeout and later conflicted with main, this script left it for a
// person every day, and the bump held its versions for a batch due nine days on.
//
//   node _tools/scripts/ci/bump-merge.mjs --branch engines/bump [--repo owner/name] [--merge]
//
// Reads with GITHUB_TOKEN (or GH_TOKEN, or anonymously on a public repository) and merges with BUMP_TOKEN, the
// workflows' ENGINE_BUMP_TOKEN: a merge made with GITHUB_TOKEN starts no CI on main.
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const BASE = "main";

// The conclusions that let a pull request merge. Everything else a finished check can say (failure, cancelled,
// timed_out, action_required, stale, startup_failure, a status's error) needs a person.
const GREEN = new Set(["success", "skipped", "neutral"]);

// The fields the verdict reads, from the REST API's pull request. A fork that was deleted leaves `head.repo` null.
export const pullOf = (pull) => ({
    number: pull.number,
    state: pull.state,
    draft: pull.draft === true,
    base: pull.base.ref,
    head: pull.head.ref,
    headRepository: pull.head.repo?.full_name,
    sha: pull.head.sha,
});

// One list from the three places GitHub reports on a commit. `kind` is "check" for a check run or a commit status,
// which is a job that ran, and "run" for a workflow run, which only says whether its jobs are over.
export const checksOf = ({ checkRuns = [], statuses = [], workflowRuns = [] }) => [
    ...checkRuns.map((run) => ({ kind: "check", name: run.name, pending: run.status !== "completed", conclusion: run.conclusion ?? "no conclusion" })),
    ...statuses.map((status) => ({ kind: "check", name: status.context, pending: status.state === "pending", conclusion: status.state })),
    ...workflowRuns.map((run) => ({
        kind: "run",
        name: `${run.name} workflow run`,
        pending: run.status !== "completed",
        conclusion: run.conclusion ?? "no conclusion",
    })),
];

const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;

// What to do with one pull request: `merge` it, `wait` for the next run, or `leave` it for a person. `reason` finishes
// the sentence "pull request #n …:" and `checks` are the names it is about. `repository` is owner/name and `branch` the
// one bump branch the calling workflow writes.
export const verdictOf = ({ pull, checks, repository, branch }) => {
    const leave = (reason, about = []) => ({ action: "leave", reason, checks: about.map((check) => check.name) });
    const wait = (reason, about = []) => ({ action: "wait", reason, checks: about.map((check) => check.name) });

    if (pull.state !== "open") {
        return leave(`it is ${pull.state}, not open`);
    }
    // A fork's branch of the same name is somebody else's code, however green.
    if (pull.headRepository !== repository) {
        return leave(`its head is in ${pull.headRepository ?? "a deleted fork"}, not in ${repository}`);
    }
    if (pull.head !== branch) {
        return leave(`its head is ${pull.head}, not ${branch}`);
    }
    if (pull.base !== BASE) {
        return leave(`it is based on ${pull.base}, not ${BASE}`);
    }
    if (pull.draft) {
        return leave("it is a draft");
    }

    const failed = checks.filter((check) => !check.pending && !GREEN.has(check.conclusion));
    if (failed.length > 0) {
        const named = failed.map((check) => `${check.name} (${check.conclusion})`).join(", ");
        return leave(`${count(failed.length, "check")} did not pass: ${named}`, failed);
    }
    const pending = checks.filter((check) => check.pending);
    if (pending.length > 0) {
        return wait(`${pending.length} of ${count(checks.length, "check")} not finished: ${pending.map((check) => check.name).join(", ")}`, pending);
    }
    const ran = checks.filter((check) => check.kind === "check");
    const runs = checks.filter((check) => check.kind === "run");
    if (ran.length === 0) {
        return wait("no check has reported on its head");
    }
    if (runs.length === 0) {
        return wait(`no workflow has run on its head: ${count(ran.length, "check")} reported, none of them from this repository's CI`, ran);
    }
    // Skipped and neutral do not block, and they prove nothing either.
    const succeeded = ran.filter((check) => check.conclusion === "success");
    if (succeeded.length === 0) {
        return leave(`no check succeeded: all ${ran.length} were skipped or neutral`, ran);
    }
    if (!runs.some((check) => check.conclusion === "success")) {
        return leave(`no workflow run succeeded: all ${runs.length} were skipped or neutral`, runs);
    }
    return {
        action: "merge",
        reason: `all ${count(ran.length, "check")} finished and none failed (${succeeded.length} succeeded, ${ran.length - succeeded.length} skipped or neutral)`,
        checks: ran.map((check) => check.name),
    };
};

const PER_PAGE = 100;
// A read GitHub answers with a server error, or does not answer, is asked again; the merge is asked once.
const READ_ATTEMPTS = 3;

const client = ({ api, fetch, pause }) => {
    const call = async (path, { token, method = "GET", body } = {}) => {
        const attempts = method === "GET" ? READ_ATTEMPTS : 1;
        const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "bump-merge" };
        if (token) {
            headers.authorization = `Bearer ${token}`;
        }
        const init = { method, headers };
        if (body !== undefined) {
            init.body = body;
        }
        for (let attempt = 1; ; attempt += 1) {
            let response;
            let fault;
            try {
                response = await fetch(`${api}${path}`, init);
            } catch (error) {
                fault = error;
            }
            if (response !== undefined && (response.status < 500 || attempt >= attempts)) {
                return response;
            }
            if (attempt >= attempts) {
                throw new Error(`${method} ${path}: no answer from GitHub`, { cause: fault });
            }
            await response?.body?.cancel();
            await pause(attempt * 2000);
        }
    };

    // Every page of a list. `key` names the array in an answer that wraps it; the pull requests come bare.
    const list = async (path, token, key) => {
        const all = [];
        for (let page = 1; ; page += 1) {
            const response = await call(`${path}${path.includes("?") ? "&" : "?"}per_page=${PER_PAGE}&page=${page}`, { token });
            if (!response.ok) {
                throw new Error(`GET ${path}: ${response.status} ${(await response.text()).slice(0, 200)}`);
            }
            const answer = await response.json();
            const items = key === undefined ? answer : answer[key];
            all.push(...items);
            if (items.length < PER_PAGE) {
                return all;
            }
        }
    };

    return { call, list };
};

// Reads the branch's open pull requests and their checks, merges the one whose verdict says so when `merge` is set,
// and answers the sentences to say, whether anything merged, and whether one is stuck: no later run merges it unless the
// branch is rebuilt. One a person holds (a draft, another base) names no check, and is not stuck. Only `merge: true` with a `mergeToken` ever reaches a
// write. A merge GitHub refuses is a sentence, not an error: the workflow goes on and refreshes the pull request.
export const run = async ({ repository, branch, merge = false, readToken, mergeToken, api = "https://api.github.com", fetch = globalThis.fetch, pause }) => {
    const github = client({ api, fetch, pause: pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))) });
    const [owner] = repository.split("/");
    const listed = await github.list(`/repos/${repository}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`, readToken);
    // GitHub ignores a `head` filter it cannot parse and answers every open pull request, so the branch is checked here.
    const pulls = listed.map(pullOf).filter((pull) => pull.head === branch);
    if (pulls.length === 0) {
        return { merged: false, stuck: false, lines: [`No open pull request on \`${branch}\`: nothing to merge.`] };
    }

    const lines = [];
    let merged = false;
    let stuck = false;
    for (const pull of pulls) {
        const commit = `/repos/${repository}/commits/${pull.sha}`;
        const [checkRuns, statuses, workflowRuns] = await Promise.all([
            github.list(`${commit}/check-runs?filter=latest`, readToken, "check_runs"),
            github.list(`${commit}/status`, readToken, "statuses"),
            github.list(`/repos/${repository}/actions/runs?head_sha=${pull.sha}`, readToken, "workflow_runs"),
        ]);
        const verdict = verdictOf({ pull, checks: checksOf({ checkRuns, statuses, workflowRuns }), repository, branch });
        const subject = `Pull request #${pull.number} (\`${pull.head}\` at ${pull.sha.slice(0, 7)})`;
        if (verdict.action === "leave") {
            stuck ||= verdict.checks.length > 0;
            lines.push(`${subject} is left for a person: ${verdict.reason}.`);
        } else if (verdict.action === "wait") {
            lines.push(`${subject} waits for the next run: ${verdict.reason}.`);
        } else if (!merge) {
            lines.push(`${subject} would be merged: ${verdict.reason}. Nothing merged: this run only reads.`);
        } else if (!mergeToken) {
            lines.push(`${subject} is ready and was not merged: ${verdict.reason}, but there is no ENGINE_BUMP_TOKEN, and a merge made with GITHUB_TOKEN starts no CI on main.`);
        } else {
            // Pinned to the commit whose checks were read: a push since then makes GitHub refuse.
            const response = await github.call(`/repos/${repository}/pulls/${pull.number}/merge`, {
                token: mergeToken,
                method: "PUT",
                body: JSON.stringify({ merge_method: "squash", sha: pull.sha }),
            });
            const answer = await response.json().catch(() => ({}));
            if (response.ok && answer.merged === true) {
                merged = true;
                lines.push(`${subject} is merged into ${BASE} as ${String(answer.sha).slice(0, 7)}: ${verdict.reason}.`);
            } else {
                stuck = true;
                lines.push(`${subject} was ready (${verdict.reason}) and GitHub refused the merge: ${response.status} ${answer.message ?? "no message"}. It stays open.`);
            }
        }
    }
    return { merged, stuck, lines };
};

const main = async () => {
    const args = process.argv.slice(2);
    const option = (name) => {
        const at = args.indexOf(name);
        return at === -1 ? undefined : args[at + 1];
    };
    const repository = option("--repo") ?? process.env.GITHUB_REPOSITORY;
    const branch = option("--branch");
    if (!repository || !branch) {
        console.error("usage: bump-merge.mjs --branch <bump branch> [--repo owner/name] [--merge]");
        process.exit(2);
    }
    const { stuck, lines } = await run({
        repository,
        branch,
        merge: args.includes("--merge"),
        readToken: process.env.GITHUB_TOKEN || process.env.GH_TOKEN,
        mergeToken: process.env.BUMP_TOKEN,
        api: process.env.GITHUB_API_URL || undefined,
    });
    for (const line of lines) {
        console.log(line);
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n\n")}\n\n`);
    }
    if (process.env.GITHUB_OUTPUT) {
        appendFileSync(process.env.GITHUB_OUTPUT, `stuck=${stuck}\n`);
    }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    await main();
}
