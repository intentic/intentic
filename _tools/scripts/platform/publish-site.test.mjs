// Pins what the `site-publish` job does with the sandbox's answers: it starts the workflow by its last run, follows the run
// that start made rather than an older one, and ends well only when that run did. And that the three files it joins (the
// workflow, the run target, this script) still name each other.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { publishSite, WORKFLOW_NAME } from "./publish-site.mjs";

const ROOT = join(import.meta.dirname, "../../..");
const ENV = { INTENTIC_DAEMON: "http://daemon", INTENTIC_PANEL_TOKEN: "panel-secret", INTENTIC_RUN_REPO: "intentic" };
const run = (over) => ({ runId: 7, workflow: WORKFLOW_NAME, branch: "main", trigger: "workflow_dispatch", sha: "abcdef0123", status: "queued", url: "https://run/7", ...over });

// `answers` maps a path to what each call of it gets in turn, the last one repeated; an Error is a refusal.
const rehearse = (answers, env = ENV) => {
    const asked = [];
    const said = [];
    let clock = 0;
    const fetchFn = async (url, init) => {
        const path = url.replace("http://daemon", "");
        asked.push({ path, token: init?.headers?.["x-intentic-panel"], body: init?.body === undefined ? undefined : JSON.parse(init.body) });
        const queue = answers[path] ?? [];
        const next = queue.length > 1 ? queue.shift() : queue[0];
        return next instanceof Error ? Response.json({ message: next.message }, { status: 502 }) : Response.json(next ?? {});
    };
    const result = publishSite({
        env,
        fetchFn,
        say: (line) => said.push(line),
        sleep: async (ms) => {
            clock += ms;
        },
        now: () => clock,
    });
    return { result, asked, said };
};

test("it starts the workflow by its last run, follows the new one through a hiccup, and says what is live", async () => {
    const old = run({ runId: 5, trigger: "push", status: "success" });
    const other = run({ runId: 9, workflow: "CI" });
    const { result, asked } = rehearse({
        "/ci/runs/list": [{ runs: [other, old] }, { runs: [other, old] }, { runs: [run(), other, old] }],
        "/ci/runs/dispatch": [{ ok: true }],
        "/ci/runs/run": [{ run: run({ status: "running" }) }, new Error("restarting"), { run: run({ status: "success" }) }],
    });
    assert.equal(await result, "intentic.dev is published from abcdef0");
    assert.deepEqual(asked.find(({ path }) => path === "/ci/runs/dispatch"), { path: "/ci/runs/dispatch", token: "panel-secret", body: { repo: "intentic", runId: 5 } });
    assert.deepEqual(new Set(asked.filter(({ path }) => path === "/ci/runs/run").map(({ body }) => body.runId)), new Set([7]));
});

test("a last run too old for the sandbox's list is read off GitHub, which is never sent the sandbox's token", async () => {
    const github = "https://api.github.com/repos/intentic/intentic/actions/workflows/site-publish.yml/runs?branch=main&per_page=1";
    const { result, asked } = rehearse({
        "/ci/runs/list": [{ runs: [] }, { runs: [run({ status: "success" })] }],
        [github]: [{ workflow_runs: [{ id: 3 }] }],
        "/ci/runs/dispatch": [{ ok: true }],
    });
    await result;
    assert.deepEqual(asked.find(({ path }) => path === github), { path: github, token: undefined, body: undefined });
    assert.equal(asked.find(({ path }) => path === "/ci/runs/dispatch").body.runId, 3);
});

test("a run that failed fails the job, naming the step", async () => {
    const { result } = rehearse({
        "/ci/runs/list": [{ runs: [run({ runId: 5 })] }, { runs: [run({ status: "failed" })] }],
        "/ci/runs/dispatch": [{ ok: true }],
        "/ci/runs/failed-steps": [{ steps: [{ job: "publish", id: 1, steps: ["Build and publish the site"] }] }],
    });
    await assert.rejects(result, /failed at "Build and publish the site".*https:\/\/run\/7/u);
});

test("a refused start and a run that never shows end it, and a shell without the sandbox's token is told where to press", async () => {
    const listed = { "/ci/runs/list": [{ runs: [run({ runId: 5 })] }] };
    await assert.rejects(rehearse({ ...listed, "/ci/runs/dispatch": [new Error("Resource not accessible")] }).result, /502: Resource not accessible/u);
    await assert.rejects(rehearse({ ...listed, "/ci/runs/dispatch": [{ ok: true }] }).result, /shows no run yet/u);
    await assert.rejects(rehearse({}, {}).result, /press Run on site-publish in Apps/u);
});

test("the workflow, the run target and this script name each other", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/site-publish.yml"), "utf8");
    assert.match(workflow, new RegExp(`^name: ${WORKFLOW_NAME}$`, "mu"));
    assert.match(workflow, /^ {2}workflow_dispatch:$/mu);
    const target = JSON.parse(readFileSync(join(ROOT, ".intentic/run.json"), "utf8")).targets.find(({ name }) => name === "site-publish");
    assert.ok(existsSync(join(ROOT, target.command.replace(/^node /u, ""))));
});
