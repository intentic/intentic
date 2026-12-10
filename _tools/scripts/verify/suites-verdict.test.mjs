import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { reportedCases, verdictLine, verdictOf } from "./suites-verdict.mjs";

const script = fileURLToPath(new URL("suites-verdict.mjs", import.meta.url));

// A bun JUnit report as suites writes one (`--reporter=junit`), holding the given test cases.
const report = (cases) =>
    [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<testsuites name="bun test">',
        '  <testsuite name="src/a.test.ts" file="src/a.test.ts">',
        ...cases.map(({ name, outcome }) =>
            outcome === "failed"
                ? `    <testcase name="${name}" classname="" file="src/a.test.ts" line="3"><failure type="AssertionError" /></testcase>`
                : outcome === "skipped"
                  ? `    <testcase name="${name}" classname="" file="src/a.test.ts" line="3"><skipped /></testcase>`
                  : `    <testcase name="${name}" classname="" file="src/a.test.ts" line="3" />`,
        ),
        "  </testsuite>",
        "</testsuites>",
    ].join("\n");

const withReports = (reports, read) => {
    const dir = mkdtempSync(join(tmpdir(), "suites-verdict-"));
    try {
        for (const [name, cases] of Object.entries(reports)) {
            writeFileSync(join(dir, name), report(cases));
        }
        return read(dir);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
};

const verdictFor = (outcome, reports) => withReports(reports, (dir) => verdictOf({ lane: "devices-windows", outcome, ...reportedCases(dir) }));

test("a failed step with no test reported is an error that says no test ran, apart from failing tests", () => {
    const crashed = verdictOf({ lane: "devices-windows", outcome: "failure", ...reportedCases(join(tmpdir(), "suites-verdict-none-written")) });
    assert.equal(crashed.level, "error");
    assert.equal(crashed.title, "devices-windows: no test ran");
    assert.match(crashed.message, /harness/u);

    const onlySkipped = verdictFor("failure", { "_intentic_machine.unit.xml": [{ name: "stood down", outcome: "skipped" }] });
    assert.equal(onlySkipped.level, "error");
});

test("failing tests are a warning that names them, and counts the ones past the first five", () => {
    const failing = verdictFor("failure", {
        "_intentic_machine.unit.xml": [
            { name: "passes", outcome: "passed" },
            ...Array.from({ length: 7 }, (_, at) => ({ name: `breaks ${at}`, outcome: "failed" })),
        ],
        "_intentic_keyring.unit.xml": [{ name: "passes too", outcome: "passed" }],
    });
    assert.equal(failing.level, "warning");
    assert.equal(failing.title, "devices-windows: 7 failing tests");
    assert.match(failing.message, /^7 tests of 9 failed: src\/a\.test\.ts › breaks 0 \(_intentic_machine\.unit\)/u);
    assert.match(failing.message, /and 2 more\./u);
    assert.doesNotMatch(failing.message, /breaks 5/u);
});

test("a failed step whose tests all passed failed outside them", () => {
    const outside = verdictFor("failure", { "_intentic_machine.unit.xml": [{ name: "passes", outcome: "passed" }] });
    assert.equal(outside.level, "warning");
    assert.equal(outside.title, "devices-windows: a suite failed outside its tests");
});

test("a passing step is annotated only when its reports hold no test that ran", () => {
    assert.equal(verdictFor("success", { "_intentic_machine.unit.xml": [{ name: "passes", outcome: "passed" }] }).level, undefined);
    assert.equal(verdictFor("success", {}).level, undefined);
    assert.equal(verdictFor("success", { "_intentic_machine.unit.xml": [] }).level, "warning");
    assert.equal(verdictFor("skipped", {}).level, undefined);
});

test("inside GitHub Actions the verdict is a workflow command with its title escaped", () => {
    const verdict = { level: "error", title: "lane: no test ran, at all", message: "100% broken\nsee log" };
    assert.equal(verdictLine(verdict, { GITHUB_ACTIONS: "true" }), "::error title=lane%3A no test ran%2C at all::100%25 broken%0Asee log");
    assert.equal(verdictLine(verdict, {}), "error: lane: no test ran, at all: 100% broken\nsee log");
    assert.equal(verdictLine({ ...verdict, level: undefined }, { GITHUB_ACTIONS: "true" }), undefined);
});

test("the script annotates, writes the step summary and exits 0 whatever the step's outcome", () => {
    const dir = mkdtempSync(join(tmpdir(), "suites-verdict-run-"));
    try {
        const summary = join(dir, "summary.md");
        writeFileSync(summary, "");
        const ran = spawnSync(process.execPath, [script, "--lane", "devices-windows", "--outcome", "failure", "--reports", join(dir, "absent")], {
            encoding: "utf8",
            env: { ...process.env, GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary },
        });
        assert.equal(ran.status, 0);
        assert.match(ran.stdout, /^::error title=devices-windows%3A no test ran::/u);
        assert.match(readFileSync(summary, "utf8"), /#### devices-windows: no test ran/u);

        const usage = spawnSync(process.execPath, [script, "--lane", "devices-windows"], { encoding: "utf8" });
        assert.equal(usage.status, 2);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
