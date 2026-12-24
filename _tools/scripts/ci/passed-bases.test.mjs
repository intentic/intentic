// Pins which earlier commit each of main's checks compares with, and that the job names it goes by are the workflows'.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { jobsOf as declaredJobs, workflowText } from "../../checks/lib/workflows.mjs";
import { repoRoot } from "../../constants/src/node.mjs";
import { earlierRuns, LOOK_BACK, passedBases, PROOF } from "./passed-bases.mjs";

const root = repoRoot(import.meta.url);

// Runs newest first, each with the jobs that succeeded in it; `failed` ones are listed too, as GitHub lists them.
const history = (...runs) => {
    const asked = [];
    const listed = runs.map(({ sha, event = "push", conclusion = "failure" }, index) => ({ id: 100 - index, head_sha: sha, event, conclusion }));
    const jobsOf = async (run) => {
        asked.push(run.head_sha);
        const { passed = [], failed = [], skipped = [] } = runs.find(({ sha }) => sha === run.head_sha);
        return [
            ...passed.map((name) => ({ name, conclusion: "success" })),
            ...failed.map((name) => ({ name, conclusion: "failure" })),
            ...skipped.map((name) => ({ name, conclusion: "skipped" })),
        ];
    };
    return { runs: listed, jobsOf, before: "before", asked };
};

test("each check compares with the last commit it passed at, whatever the others did there", async () => {
    const { bases, unproved } = await passedBases(
        history(
            { sha: "c", passed: ["checks / blood-check"], failed: ["checks / ic-check"] },
            { sha: "b", passed: ["checks / ic-check"], failed: ["checks / blood-check"] },
            { sha: "a", conclusion: "success" },
        ),
    );
    assert.equal(bases.blood, "c");
    assert.equal(bases.ic, "b");
    assert.equal(bases.desktop, "a");
    assert.deepEqual(unproved, []);
});

test("a check that was skipped, or whose push was replaced in the queue, proved nothing there", async () => {
    const { bases } = await passedBases(
        history({ sha: "c", conclusion: "cancelled", skipped: ["checks"] }, { sha: "b", skipped: ["checks / blood-check"] }, { sha: "a", passed: ["checks / blood-check"] }),
    );
    assert.equal(bases.blood, "a");
});

test("a run still going counts for what already passed in it", async () => {
    const { bases } = await passedBases(history({ sha: "b", conclusion: null, passed: ["checks / migrations"] }, { sha: "a", conclusion: "success" }));
    assert.equal(bases.migrations, "b");
    assert.equal(bases.platform, "a");
});

test("a deploy that failed is tried again by the next push, and its migrations stay fixed where they passed", async () => {
    const { bases } = await passedBases(
        history({ sha: "b", passed: ["checks / migrations", "checks / e2e-platform"], failed: ["images-platform"] }, { sha: "a", passed: ["images-platform", "checks / migrations"] }),
    );
    assert.equal(bases.platform, "a");
    assert.equal(bases.migrations, "b");
});

test("the sandbox images are published by their own jobs or by a release", async () => {
    const own = await passedBases(history({ sha: "b", passed: ["images (amd64)"] }, { sha: "a", passed: ["images-merge"] }));
    assert.equal(own.bases.images, "a");
    const released = await passedBases(history({ sha: "b", passed: ["release / publish"] }, { sha: "a", passed: ["images-merge"] }));
    assert.equal(released.bases.images, "b");
});

test("only a push's passing run speaks for what it skipped: one dispatched by hand publishes nothing", async () => {
    const { bases } = await passedBases(
        history({ sha: "b", event: "workflow_dispatch", conclusion: "success", passed: ["checks / blood-check"], skipped: ["images-platform"] }, { sha: "a", conclusion: "success" }),
    );
    assert.equal(bases.blood, "b");
    assert.equal(bases.platform, "a");
});

test("a check nothing proves goes back to the oldest run, and to the previous push when there is none", async () => {
    const some = await passedBases(history({ sha: "b" }, { sha: "a" }));
    assert.equal(some.bases.blood, "a");
    assert.equal(some.unproved.length, Object.keys(PROOF).length);
    const none = await passedBases(history());
    assert.equal(none.bases.blood, "before");
});

test("a passing push ends the search, so no run's jobs are read past it", async () => {
    const past = history({ sha: "c" }, { sha: "b", conclusion: "success" }, { sha: "a" });
    await passedBases(past);
    assert.deepEqual(past.asked, ["c"]);
});

test("only runs from before this one are compared with, and never one of the same commit", () => {
    const runs = Array.from({ length: 60 }, (_, index) => ({ id: index + 1, head_sha: `sha${index + 1}` }));
    const seen = earlierRuns([...runs, { id: 30.5, head_sha: "sha31" }], { runId: 31, sha: "sha31" });
    assert.deepEqual(seen.map(({ id }) => id), Array.from({ length: 30 }, (_, index) => 30 - index));
    assert.equal(earlierRuns(runs, { runId: 61, sha: "" }).length, LOOK_BACK);
});

// A renamed job would never be found again, and its check would compare with forty runs ago on every push.
test("every job a proof names is one the workflows declare", () => {
    const checks = declaredJobs(workflowText("checks.yml"));
    const ci = declaredJobs(workflowText("ci.yml"));
    const release = declaredJobs(workflowText("release.yml"));
    for (const job of Object.values(PROOF).flatMap((ways) => ways.flat())) {
        const [, released] = /^release \/ (.+)$/.exec(job) ?? [];
        assert.ok(released === undefined ? checks.has(job) || ci.has(job) : release.has(released), `no workflow declares ${job}`);
    }
});

test("affected.mjs's triggers each have a proof, and take the base they are given", (t) => {
    const affected = (...flags) => {
        const ran = spawnSync(process.execPath, [join(root, "_tools/scripts/verify/affected.mjs"), "HEAD", "HEAD", ...flags], { cwd: root, encoding: "utf8" });
        assert.equal(ran.status, 0, ran.stderr);
        return Object.fromEntries(ran.stdout.trim().split("\n").map((line) => line.split("=")));
    };
    const quiet = affected();
    assert.deepEqual(Object.keys(quiet).filter((trigger) => !(trigger in PROOF)), []);
    assert.ok(Object.values(quiet).every((moved) => moved === "false"));
    // An unknown commit is no base, so everything counts as moved: for that trigger alone.
    const scratch = mkdtempSync(join(tmpdir(), "passed-bases-"));
    t.after(() => rmSync(scratch, { recursive: true, force: true }));
    const file = join(scratch, "bases.json");
    writeFileSync(file, JSON.stringify({ blood: "0123456789".repeat(4) }));
    assert.deepEqual(affected("--bases", file), { ...quiet, blood: "true" });
});

// The slot main's checks share is only one if nothing inside asks for another, and only orders pushes if nothing goes first.
test("main's checks hold one queue slot, joined as the run starts, and never cancel what is running", () => {
    const text = workflowText("ci.yml");
    const caller = /^ {2}checks:\n((?: {4}.*\n| *\n)+)/mu.exec(text)?.[1] ?? "";
    assert.deepEqual(declaredJobs(text).get("checks")?.needs, []);
    assert.match(caller, /cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/u);
    assert.doesNotMatch(workflowText("checks.yml"), /^\s*concurrency:/mu);
});

test("the verdict waits for every check, or a publisher would go ahead of one", () => {
    const jobs = declaredJobs(workflowText("checks.yml"));
    assert.deepEqual([...jobs.keys()].filter((job) => job !== "verdict").toSorted(), jobs.get("verdict")?.needs.toSorted());
});
