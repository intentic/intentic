// Pins when a look at main publishes the site by itself: only for a change Cloudflare did not build and nobody has
// published since, never beside a build that is going or was good, and not over and over when the site does not build.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide, siteBehind } from "./site-behind.mjs";

const ROOT = join(import.meta.dirname, "../../..");
const at = (time) => `2026-12-30T${time}:00Z`;
const NOW = Date.parse(at("14:00"));
const build = (conclusion, time = "13:00") => ({ status: "COMPLETED", conclusion, completedAt: at(time) });
const published = (head_sha, over) => ({
    head_sha,
    status: "completed",
    conclusion: "success",
    updated_at: at("13:30"),
    html_url: "https://run/1",
    ...over,
});
// Main, newest first: `later` does not touch the site, `site` does, `older` is what was live before it.
const main = (siteBuild) => [{ sha: "later" }, { sha: "site", build: siteBuild }, { sha: "older", build: build("SUCCESS", "09:00") }];
const publishes = (siteBuild, runs = [], now = NOW) => decide({ commits: main(siteBuild), runs, now }).publish;

test("a change Cloudflare did not build is published, once", () => {
    assert.equal(publishes(build("FAILURE")), true);
    assert.equal(publishes(build("FAILURE"), [published("older")]), true, "a publish from before the change does not hold it");
    assert.equal(publishes(build("FAILURE"), [published("site")]), false);
    assert.equal(publishes(build("FAILURE"), [published("later")]), false, "a publish of a later commit holds it too");
});

test("nothing is started beside a build that is going, was good, or says nothing", () => {
    const going = decide({ commits: main({ status: "IN_PROGRESS", conclusion: null, completedAt: null }), runs: [], now: NOW });
    assert.equal(going.publish, false);
    assert.match(going.why, /still building/u);
    assert.equal(publishes(build("SUCCESS")), false);
    assert.equal(publishes(build("CANCELLED")), false);
    assert.equal(decide({ commits: [{ sha: "later" }], runs: [], now: NOW }).publish, false);
});

test("a publish that is going holds the change it was started on, and one started before it is followed by another", () => {
    const going = (sha, status) => published(sha, { status, conclusion: null });
    assert.equal(publishes(build("FAILURE"), [going("site", "in_progress")]), false);
    assert.equal(publishes(build("FAILURE"), [going("later", "queued")]), false);
    assert.equal(publishes(build("FAILURE"), [going("older", "in_progress")]), true);
    assert.equal(publishes(build("SUCCESS"), [going("older", "in_progress")]), true, "it would replace Cloudflare's newer build");
    assert.match(
        readFileSync(join(ROOT, ".github/workflows/site-publish.yml"), "utf8"),
        /^concurrency:\n {2}group: site-publish\n {2}cancel-in-progress: false$/mu,
        "two at once would leave whichever ended last live",
    );
});

test("an older publish that finished after Cloudflare's newer build is put right", () => {
    assert.equal(publishes(build("SUCCESS"), [published("older", { updated_at: at("13:01") })]), true);
    assert.equal(publishes(build("SUCCESS"), [published("older", { updated_at: at("12:59") })]), false);
});

test("a site that does not build is tried twice, then every six hours", () => {
    const failed = (time) => published("later", { conclusion: "failure", updated_at: at(time) });
    assert.equal(publishes(build("FAILURE"), [failed("13:10")]), true);
    assert.equal(publishes(build("FAILURE"), [failed("13:40"), failed("13:10")]), false);
    assert.equal(publishes(build("FAILURE"), [failed("13:40"), failed("13:10")], Date.parse(at("19:41"))), true);
});

// GitHub, answering `pages` of main in turn.
const rehearse = async (pages, over) => {
    const asked = [];
    const fetchFn = async (url, { method, body }) => {
        const path = url.replace("https://github", "");
        asked.push({ path, method, body: body === undefined ? undefined : JSON.parse(body) });
        if (path === "/graphql") {
            return Response.json(pages.shift());
        }
        return path.endsWith("/dispatches") ? new Response(null, { status: 204 }) : Response.json({ workflow_runs: [] });
    };
    const env = { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "acme/web", GITHUB_API_URL: "https://github" };
    const decision = await siteBehind({ env, fetchFn, now: () => NOW, ...over });
    return { decision, asked, started: asked.filter(({ path }) => path.endsWith("/dispatches")) };
};
const page = (nodes, endCursor = null) => ({
    data: { repository: { ref: { target: { history: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes } } } } },
});
const node = (oid, checkRun) => ({ oid, checkSuites: { nodes: checkRun === undefined ? [] : [{ checkRuns: { nodes: [checkRun] } }] } });

test("it reads main back to Cloudflare's last answer and starts the workflow on main", async () => {
    const { asked, started } = await rehearse([page([node("later")], "next"), page([node("site", build("FAILURE"))], "more")]);
    assert.deepEqual(
        asked.filter(({ path }) => path === "/graphql").map(({ body }) => body.variables.after),
        [null, "next"],
    );
    assert.deepEqual(started, [{ path: "/repos/acme/web/actions/workflows/site-publish.yml/dispatches", method: "POST", body: { ref: "main" } }]);
});

test("a dry run starts nothing, and an answer without main is an error rather than a quiet pass", async () => {
    const dry = await rehearse([page([node("site", build("FAILURE"))])], { dryRun: true });
    assert.equal(dry.decision.publish, true);
    assert.deepEqual(dry.started, []);
    await assert.rejects(rehearse([{ data: null, errors: [{ message: "Resource not accessible" }] }]), /Resource not accessible/u);
});

test("the workflow runs this script and may start the one it names", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/site-behind.yml"), "utf8");
    assert.match(workflow, /run: node _tools\/scripts\/platform\/site-behind\.mjs$/mu);
    assert.match(workflow, /^ {6}actions: write$/mu);
    assert.match(workflow, /^ {2}check_run:\n(?: {4}#.*\n)* {4}types: \[completed\]$/mu, "GitHub's schedule alone is hours late");
    assert.match(readFileSync(join(ROOT, ".github/workflows/site-publish.yml"), "utf8"), /^ {2}workflow_dispatch:$/mu);
});
