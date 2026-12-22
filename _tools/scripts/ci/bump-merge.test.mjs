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

test("a pull request whose every check finished green is merged", () => {
    assert.deepEqual(verdict(), {
        action: "merge",
        reason: "all 3 checks finished and none failed (2 succeeded, 1 skipped or neutral)",
        checks: ["quick", "verify-core / verify", "release"],
    });
});

test("one check still queued or running waits for the next run, and is named", () => {
    for (const status of ["queued", "in_progress", "waiting", "requested", "pending"]) {
        const got = verdict({ checkRuns: [...GREEN_RUNS, checkRun("local-face", null, status)] });
        assert.equal(got.action, "wait", status);
        assert.equal(got.reason, "1 of 5 checks not finished: local-face");
        assert.deepEqual(got.checks, ["local-face"]);
    }
});

test("one failed check leaves the pull request for a person, and is named with what it concluded", () => {
    const got = verdict({ checkRuns: [...GREEN_RUNS, checkRun("migrations", "failure")] });
    assert.deepEqual(got, { action: "leave", reason: "1 check did not pass: migrations (failure)", checks: ["migrations"] });
});

// Pull request #80 on 2026-12-21: every other job green, `quick` cancelled, and the run cancelled with it.
test("one cancelled check leaves the pull request for a person", () => {
    const got = verdict({ checkRuns: [...GREEN_RUNS.slice(1), checkRun("quick", "cancelled")], workflowRuns: [workflowRun("CI", "cancelled")] });
    assert.deepEqual(got, {
        action: "leave",
        reason: "2 checks did not pass: quick (cancelled), CI workflow run (cancelled)",
        checks: ["quick", "CI workflow run"],
    });
});

test("timed out, action_required, stale, a startup failure and a check finished without a conclusion all need a person", () => {
    for (const conclusion of ["timed_out", "action_required", "stale", "startup_failure", null]) {
        assert.equal(verdict({ checkRuns: [...GREEN_RUNS, checkRun("quick", conclusion)] }).action, "leave", String(conclusion));
    }
});

test("a failed check outranks a pending one: re-running it is a person's call", () => {
    const got = verdict({ checkRuns: [checkRun("quick", "failure"), checkRun("local-face", null, "in_progress")] });
    assert.equal(got.action, "leave");
    assert.deepEqual(got.checks, ["quick"]);
});

test("no checks at all waits: nothing has run on the head yet", () => {
    assert.deepEqual(verdict({ checkRuns: [], workflowRuns: [] }), { action: "wait", reason: "no check has reported on its head", checks: [] });
    // A finished workflow run with no job behind it is not a check either.
    assert.equal(verdict({ checkRuns: [], workflowRuns: [workflowRun("CI", "success")] }).action, "wait");
});

test("skipped and neutral checks do not block a merge that one success stands behind", () => {
    const got = verdict({ checkRuns: [checkRun("release", "skipped"), checkRun("advisories", "neutral"), checkRun("quick", "success")] });
    assert.equal(got.action, "merge");
    assert.equal(got.reason, "all 3 checks finished and none failed (1 succeeded, 2 skipped or neutral)");
});

test("skipped and neutral checks alone prove nothing, so the pull request is left for a person", () => {
    const got = verdict({ checkRuns: [checkRun("release", "skipped"), checkRun("advisories", "neutral")] });
    assert.equal(got.action, "leave");
    assert.equal(got.reason, "no check succeeded: all 2 were skipped or neutral");
    const skippedRun = verdict({ workflowRuns: [workflowRun("CI", "skipped")] });
    assert.deepEqual(skippedRun, { action: "leave", reason: "no workflow run succeeded: all 1 were skipped or neutral", checks: ["CI workflow run"] });
});

// The Cloudflare build and code scanning report on every push, whether or not a workflow ever started.
test("green checks from apps alone wait: without a workflow run, this repository's CI has not looked at the head", () => {
    const got = verdict({ checkRuns: [checkRun("Workers Builds: intentic", "success"), checkRun("CodeQL", "success")], workflowRuns: [] });
    assert.deepEqual(got, {
        action: "wait",
        reason: "no workflow has run on its head: 2 checks reported, none of them from this repository's CI",
        checks: ["Workers Builds: intentic", "CodeQL"],
    });
});

// A job behind a `needs` has no check run until the jobs before it finish.
test("a workflow run still going waits, even while every check that exists is green", () => {
    const got = verdict({ workflowRuns: [workflowRun("CI", null, "in_progress"), workflowRun("CodeQL", "success")] });
    assert.deepEqual(got, { action: "wait", reason: "1 of 5 checks not finished: CI workflow run", checks: ["CI workflow run"] });
});

// A pull request opened with GITHUB_TOKEN: the runs have no job, and the apps' checks are green on their own.
test("a workflow run parked at action_required leaves the pull request for a person", () => {
    const got = verdict({ checkRuns: [checkRun("CodeQL", "success")], workflowRuns: [workflowRun("CI", "action_required")] });
    assert.deepEqual(got, { action: "leave", reason: "1 check did not pass: CI workflow run (action_required)", checks: ["CI workflow run"] });
});

test("a commit status counts as a check: pending waits, failure and error leave, success merges", () => {
    const status = (state) => verdict({ checkRuns: [], statuses: [{ context: "deploy/preview", state }] });
    assert.equal(status("success").action, "merge");
    assert.equal(status("pending").action, "wait");
    assert.equal(status("failure").reason, "1 check did not pass: deploy/preview (failure)");
    assert.equal(status("error").action, "leave");
});

test("a cross-repository pull request is never merged, however green: a fork's branch of the same name is not the bump", () => {
    const fork = verdict({ pull: restPull({ head: { ref: BRANCH, sha: SHA, repo: { full_name: "someone/intentic" } } }) });
    assert.deepEqual(fork, { action: "leave", reason: "its head is in someone/intentic, not in intentic/intentic", checks: [] });
    const deleted = verdict({ pull: restPull({ head: { ref: BRANCH, sha: SHA, repo: null } }) });
    assert.equal(deleted.reason, "its head is in a deleted fork, not in intentic/intentic");
});

test("a draft is left alone, which is how a person holds a bump", () => {
    assert.deepEqual(verdict({ pull: restPull({ draft: true }) }), { action: "leave", reason: "it is a draft", checks: [] });
});

test("a base other than main is left alone", () => {
    assert.deepEqual(verdict({ pull: restPull({ base: { ref: "release/1.x" } }) }), { action: "leave", reason: "it is based on release/1.x, not main", checks: [] });
});

test("a closed pull request and another branch's pull request are left alone", () => {
    assert.equal(verdict({ pull: restPull({ state: "closed" }) }).reason, "it is closed, not open");
    const other = verdict({ pull: restPull({ head: { ref: "tools/bump", sha: SHA, repo: { full_name: REPOSITORY } } }) });
    assert.equal(other.reason, "its head is tools/bump, not engines/bump");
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

test("a run without --merge reads, says what it would do, and writes nothing", async () => {
    const hub = github();
    const { merged, lines } = await ask(hub);
    assert.equal(merged, false);
    assert.deepEqual(lines, [
        "Pull request #77 (`engines/bump` at 893ea16) would be merged: all 3 checks finished and none failed (2 succeeded, 1 skipped or neutral). Nothing merged: this run only reads.",
    ]);
    assert.deepEqual(hub.writes(), []);
    // Only this repository's own branch is asked for, and the checks are the head commit's.
    assert.deepEqual(hub.calls[0].query, { state: "open", head: "intentic:engines/bump", per_page: "100", page: "1" });
    assert.deepEqual(hub.calls.find((call) => call.path.endsWith("/actions/runs")).query, { head_sha: SHA, per_page: "100", page: "1" });
});

test("a green pull request is squash-merged with the bump token, pinned to the commit whose checks were read", async () => {
    const hub = github();
    const { merged, lines } = await ask(hub, { merge: true });
    assert.equal(merged, true);
    assert.deepEqual(lines, [
        "Pull request #77 (`engines/bump` at 893ea16) is merged into main as 0123456: all 3 checks finished and none failed (2 succeeded, 1 skipped or neutral).",
    ]);
    assert.deepEqual(hub.writes(), [
        { method: "PUT", path: `/repos/${REPOSITORY}/pulls/77/merge`, query: {}, token: "Bearer bump", body: JSON.stringify({ merge_method: "squash", sha: SHA }) },
    ]);
    assert.ok(hub.calls.filter((call) => call.method === "GET").every((call) => call.token === "Bearer read"));
});

test("without the bump token a green pull request is not merged, and the run says why", async () => {
    for (const mergeToken of [undefined, ""]) {
        const hub = github();
        const { merged, lines } = await ask(hub, { merge: true, mergeToken });
        assert.equal(merged, false);
        assert.match(lines[0], /^Pull request #77 .* is ready and was not merged: .* there is no ENGINE_BUMP_TOKEN/);
        assert.deepEqual(hub.writes(), []);
    }
});

test("--merge writes nothing for a pull request that waits or is left", async () => {
    const pending = github({ checkRuns: [...GREEN_RUNS, checkRun("local-face", null, "in_progress")] });
    assert.deepEqual((await ask(pending, { merge: true })).lines, [
        "Pull request #77 (`engines/bump` at 893ea16) waits for the next run: 1 of 5 checks not finished: local-face.",
    ]);
    const cancelled = github({ checkRuns: [...GREEN_RUNS, checkRun("quick", "cancelled")] });
    assert.deepEqual((await ask(cancelled, { merge: true })).lines, [
        "Pull request #77 (`engines/bump` at 893ea16) is left for a person: 1 check did not pass: quick (cancelled).",
    ]);
    const draft = github({ pulls: [restPull({ draft: true })] });
    assert.deepEqual((await ask(draft, { merge: true })).lines, ["Pull request #77 (`engines/bump` at 893ea16) is left for a person: it is a draft."]);
    assert.deepEqual([...pending.writes(), ...cancelled.writes(), ...draft.writes()], []);
});

test("a merge GitHub refuses is said and is not an error, so the workflow goes on to refresh the pull request", async () => {
    const hub = github({ merge: { status: 405, body: { message: "Pull Request is not mergeable" } } });
    const { merged, lines } = await ask(hub, { merge: true });
    assert.equal(merged, false);
    assert.deepEqual(lines, [
        "Pull request #77 (`engines/bump` at 893ea16) was ready (all 3 checks finished and none failed (2 succeeded, 1 skipped or neutral)) and GitHub refused the merge: 405 Pull Request is not mergeable. It stays open.",
    ]);
    assert.equal(hub.writes().length, 1);
});

// #80 on 2026-12-22: a cancelled check left it for a person, and the bump waited nine more days for its batch.
test("a pull request no later run can merge as it stands is stuck, and one that waits or is held is not", async () => {
    const stuck = async (over) => (await ask(github(over), { merge: true })).stuck;
    assert.equal(await stuck({ checkRuns: [...GREEN_RUNS, checkRun("quick", "cancelled")] }), true);
    assert.equal(await stuck({ merge: { status: 405, body: { message: "Pull Request has merge conflicts" } } }), true);
    assert.equal(await stuck({}), false);
    assert.equal(await stuck({ checkRuns: [...GREEN_RUNS, checkRun("local-face", null, "queued")] }), false);
    assert.equal(await stuck({ pulls: [restPull({ draft: true })], checkRuns: [checkRun("quick", "failure")] }), false);
});

test("no open pull request on the branch is said, and nothing else is read", async () => {
    const hub = github({ pulls: [] });
    assert.deepEqual(await ask(hub, { merge: true }), { merged: false, stuck: false, lines: ["No open pull request on `engines/bump`: nothing to merge."] });
    assert.equal(hub.calls.length, 1);
});

// GitHub ignores a `head` filter it cannot parse and answers every open pull request.
test("another branch's pull request in the answer is not this workflow's to judge", async () => {
    const hub = github({ pulls: [restPull({ number: 12, head: { ref: "feature", sha: SHA, repo: { full_name: REPOSITORY } } })] });
    assert.deepEqual((await ask(hub, { merge: true })).lines, ["No open pull request on `engines/bump`: nothing to merge."]);
    assert.deepEqual(hub.writes(), []);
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
