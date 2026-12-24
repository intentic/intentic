// Pins when a bump workflow merges its own pull request. This is the one place code reaches main with nobody looking,
// and both ways of getting it wrong are quiet: a merge over a failed or unfinished check reads as a normal bump, and a
// pull request that never merges reads as CI being slow.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checksOf, pullOf, run, verdictOf } from "./bump-merge.mjs";

const REPOSITORY = "intentic/intentic";
const BRANCH = "engines/bump";
const SHA = "893ea16259836b2a512573ed848930bb628da157";

// The REST API's shapes, cut to the fields read.
const restPull = (over = {}) => ({
    number: 77,
    state: "open",
    draft: false,
    base: { ref: "main" },
    head: { ref: BRANCH, sha: SHA, repo: { full_name: REPOSITORY } },
    ...over,
});
const checkRun = (name, conclusion, status = "completed") => ({ name, status, conclusion });
const workflowRun = (name, conclusion, status = "completed") => ({ name, status, conclusion });
const GREEN_RUNS = [checkRun("quick", "success"), checkRun("verify-core / verify", "success"), checkRun("release", "skipped")];

const verdict = ({ pull = restPull(), checkRuns = GREEN_RUNS, statuses = [], workflowRuns = [workflowRun("CI", "success")] } = {}) =>
    verdictOf({ pull: pullOf(pull), checks: checksOf({ checkRuns, statuses, workflowRuns }), repository: REPOSITORY, branch: BRANCH });

const plus = (...runs) => ({ checkRuns: [...GREEN_RUNS, ...runs] });
const head = (over) => ({ pull: restPull({ head: { ref: BRANCH, sha: SHA, repo: { full_name: REPOSITORY }, ...over } }) });
const VERDICTS = [
    ["every check green or skipped", {}, "merge", []],
    ...["queued", "in_progress", "waiting", "requested", "pending"].map((status) => [`a check ${status}`, plus(checkRun("local-face", null, status)), "wait", ["local-face"]]),
    ...["failure", "cancelled", "timed_out", "action_required", "stale", "startup_failure", null].map((conclusion) => [
        `a check that concluded ${conclusion}`,
        plus(checkRun("migrations", conclusion)),
        "leave",
        ["migrations"],
    ]),
    // Re-running a failed check is a person's call.
    ["a failed check beside a pending one", { checkRuns: [checkRun("quick", "failure"), checkRun("local-face", null, "in_progress")] }, "leave", ["quick"]],
    ["nothing reported yet", { checkRuns: [], workflowRuns: [] }, "wait", []],
    ["a finished run with no job behind it", { checkRuns: [] }, "wait", []],
    ["skipped checks alone, which prove nothing", { checkRuns: [checkRun("release", "skipped"), checkRun("advisories", "neutral")] }, "leave", ["release", "advisories"]],
    ["a workflow run that was skipped", { workflowRuns: [workflowRun("CI", "skipped")] }, "leave", ["CI workflow run"]],
    // The Cloudflare build and code scanning report on every push, whether or not a workflow ever started.
    ["green checks from apps alone", { checkRuns: [checkRun("CodeQL", "success")], workflowRuns: [] }, "wait", ["CodeQL"]],
    // A job behind a `needs` has no check run until the jobs before it finish.
    ["a workflow run still going, every check green", { workflowRuns: [workflowRun("CI", null, "in_progress")] }, "wait", ["CI workflow run"]],
    // A pull request opened with GITHUB_TOKEN: the runs have no job, and the apps' checks are green on their own.
    ["a workflow run parked at action_required", { workflowRuns: [workflowRun("CI", "action_required")] }, "leave", ["CI workflow run"]],
    ...[["success", "merge"], ["pending", "wait"], ["failure", "leave"], ["error", "leave"]].map(([state, action]) => [
        `a commit status ${state}`,
        { statuses: [{ context: "deploy/preview", state }] },
        action,
        action === "merge" ? [] : ["deploy/preview"],
    ]),
    ["a fork's branch of the same name", head({ repo: { full_name: "someone/intentic" } }), "leave", []],
    ["a deleted fork's branch", head({ repo: null }), "leave", []],
    ["another branch", head({ ref: "tools/bump" }), "leave", []],
    // How a person holds a bump.
    ["a draft", { pull: restPull({ draft: true }) }, "leave", []],
    ["another base", { pull: restPull({ base: { ref: "release/1.x" } }) }, "leave", []],
    ["a closed pull request", { pull: restPull({ state: "closed" }) }, "leave", []],
];
test("a pull request merges only when this repository's CI finished green on its own branch's head", () => {
    for (const [what, over, action, named] of VERDICTS) {
        const got = verdict(over);
        assert.equal(got.action, action, what);
        if (action !== "merge") {
            assert.deepEqual(got.checks, named, what);
        }
    }
});

// A GitHub that answers from fixtures and records every call made to it.
const github = ({ pulls = [restPull()], checkRuns = GREEN_RUNS, workflowRuns = [workflowRun("CI", "success")], merge = { status: 200, body: { merged: true, sha: "0123456789abcdef" } } } = {}) => {
    const calls = [];
    const answer = (status, body) => new Response(JSON.stringify(body), { status });
    const fetch = async (url, init) => {
        const { pathname, searchParams } = new URL(url);
        calls.push({ method: init.method, path: pathname, query: Object.fromEntries(searchParams), token: init.headers.authorization, body: init.body });
        if (init.method === "PUT" && pathname === `/repos/${REPOSITORY}/pulls/77/merge`) {
            return answer(merge.status, merge.body);
        }
        if (init.method !== "GET") {
            return answer(404, {});
        }
        if (pathname === `/repos/${REPOSITORY}/pulls`) {
            return answer(200, pulls);
        }
        if (pathname === `/repos/${REPOSITORY}/commits/${SHA}/check-runs`) {
            return answer(200, { total_count: checkRuns.length, check_runs: checkRuns });
        }
        if (pathname === `/repos/${REPOSITORY}/commits/${SHA}/status`) {
            return answer(200, { state: "pending", statuses: [] });
        }
        if (pathname === `/repos/${REPOSITORY}/actions/runs`) {
            return answer(200, { total_count: workflowRuns.length, workflow_runs: workflowRuns });
        }
        return answer(404, {});
    };
    return { calls, fetch, writes: () => calls.filter((call) => call.method !== "GET") };
};
const ask = (hub, over = {}) =>
    run({ repository: REPOSITORY, branch: BRANCH, api: "https://api.test", fetch: hub.fetch, pause: async () => {}, readToken: "read", mergeToken: "bump", ...over });

test("a run without --merge reads the branch's own pull request and the head's checks, and writes nothing", async () => {
    const hub = github();
    const { merged, lines } = await ask(hub);
    assert.equal(merged, false);
    assert.match(lines[0], /would be merged: .*Nothing merged/);
    assert.deepEqual(hub.writes(), []);
    assert.deepEqual(hub.calls[0].query, { state: "open", head: "intentic:engines/bump", per_page: "100", page: "1" });
    assert.deepEqual(hub.calls.find((call) => call.path.endsWith("/actions/runs")).query, { head_sha: SHA, per_page: "100", page: "1" });
});

test("a green pull request is squash-merged with the bump token, pinned to the commit whose checks were read", async () => {
    const hub = github();
    assert.equal((await ask(hub, { merge: true })).merged, true);
    assert.deepEqual(hub.writes(), [
        { method: "PUT", path: `/repos/${REPOSITORY}/pulls/77/merge`, query: {}, token: "Bearer bump", body: JSON.stringify({ merge_method: "squash", sha: SHA }) },
    ]);
    assert.ok(hub.calls.filter((call) => call.method === "GET").every((call) => call.token === "Bearer read"));
});

// `stuck` is a pull request no later run can merge as it stands. #80 on 2026-12-22: a cancelled check left it for a
// person, and the bump waited nine more days for its batch.
test("what may not merge is not written to, and only what no later run could merge is stuck", async () => {
    for (const [what, fixture, over, stuck] of [
        ["no bump token", {}, { mergeToken: "" }, false],
        ["a check still queued", plus(checkRun("local-face", null, "queued")), {}, false],
        ["a cancelled check", plus(checkRun("quick", "cancelled")), {}, true],
        ["a draft", { pulls: [restPull({ draft: true })], checkRuns: [checkRun("quick", "failure")] }, {}, false],
        ["no pull request", { pulls: [] }, {}, false],
        // GitHub ignores a `head` filter it cannot parse and answers every open pull request.
        ["another branch's pull request in the answer", { pulls: [restPull({ number: 12, head: { ref: "feature", sha: SHA, repo: { full_name: REPOSITORY } } })] }, {}, false],
    ]) {
        const hub = github(fixture);
        const got = await ask(hub, { merge: true, ...over });
        assert.deepEqual([got.merged, got.stuck], [false, stuck], what);
        assert.deepEqual(hub.writes(), [], what);
    }
});

test("a merge GitHub refuses is said and is not an error, so the workflow goes on to refresh the pull request", async () => {
    const hub = github({ merge: { status: 405, body: { message: "Pull Request is not mergeable" } } });
    const { merged, stuck, lines } = await ask(hub, { merge: true });
    assert.deepEqual([merged, stuck], [false, true]);
    assert.match(lines[0], /GitHub refused the merge: 405 Pull Request is not mergeable/);
});

test("a read GitHub answers with a server error is asked again, and the merge is asked once", async () => {
    const hub = github({ merge: { status: 502, body: { message: "Bad Gateway" } } });
    let failures = 2;
    const flaky = async (url, init) => {
        if (init.method === "GET" && failures > 0) {
            failures -= 1;
            return new Response("{}", { status: 502 });
        }
        return hub.fetch(url, init);
    };
    const { merged, lines } = await ask(hub, { merge: true, fetch: flaky });
    assert.equal(merged, false);
    assert.match(lines[0], /GitHub refused the merge: 502 Bad Gateway\. It stays open\.$/);
    assert.equal(hub.writes().length, 1);
});

test("a list longer than one page is read to its end", async () => {
    const many = Array.from({ length: 100 }, (_, index) => checkRun(`job ${index}`, "success"));
    const hub = github();
    const paged = async (url, init) => {
        const { pathname, searchParams } = new URL(url);
        if (pathname.endsWith("/check-runs")) {
            const page = searchParams.get("page") === "1" ? many : [checkRun("the last job", "failure")];
            return new Response(JSON.stringify({ total_count: 101, check_runs: page }), { status: 200 });
        }
        return hub.fetch(url, init);
    };
    const { lines } = await ask(hub, { merge: true, fetch: paged });
    assert.deepEqual(lines, ["Pull request #77 (`engines/bump` at 893ea16) is left for a person: 1 check did not pass: the last job (failure)."]);
    assert.deepEqual(hub.writes(), []);
});
