import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { reportedCases, verdictOf } from "./suites-verdict.mjs";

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

test("a step that failed before any test ran is an error, apart from failing tests and from a failure outside them", () => {
    const passes = { name: "passes", outcome: "passed" };
    const levels = [
        ["failure", {}, "error"],
        ["failure", { "a.xml": [{ name: "stood down", outcome: "skipped" }] }, "error"],
        ["failure", { "a.xml": [passes, { name: "breaks", outcome: "failed" }] }, "warning"],
        ["failure", { "a.xml": [passes] }, "warning"],
        ["success", { "a.xml": [passes] }, undefined],
        // Replayed from turbo's cache, which writes no report; a report holding no test is a lane that found none.
        ["success", {}, undefined],
        ["success", { "a.xml": [] }, "warning"],
        ["skipped", {}, undefined],
    ];
    for (const [outcome, reports, level] of levels) {
        assert.equal(verdictFor(outcome, reports).level, level, JSON.stringify([outcome, reports]));
    }
    const { message } = verdictFor("failure", { "a.xml": [passes, ...Array.from({ length: 7 }, (_, at) => ({ name: `breaks ${at}`, outcome: "failed" }))] });
    assert.match(message, /breaks 0/u);
    assert.doesNotMatch(message, /breaks 5/u);
});

test("the script annotates with its title escaped, writes the step summary and exits 0 whatever the step's outcome", () => {
    const dir = mkdtempSync(join(tmpdir(), "suites-verdict-run-"));
    try {
        const summary = join(dir, "summary.md");
        const ran = spawnSync(process.execPath, [script, "--lane", "devices-windows", "--outcome", "failure", "--reports", join(dir, "absent")], {
            encoding: "utf8",
            env: { ...process.env, GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summary },
        });
        assert.equal(ran.status, 0);
        assert.match(ran.stdout, /^::error title=devices-windows%3A no test ran::/u);
        assert.match(readFileSync(summary, "utf8"), /devices-windows: no test ran/u);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
