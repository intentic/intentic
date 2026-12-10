#!/usr/bin/env node
// WHAT A NON-BLOCKING SUITES STEP'S FAILURE WAS, said apart. ci.yml's devices-windows lane runs its unit suites with
// continue-on-error, so its failures are annotations on a passing job. One warning for every kind of failure let a lane
// that ran nothing pass for a flaky one: from 2026-12-08 every run died in the harness before a test started (a symbolic
// link Windows refused, _tools/testing/src/throwaway-home.ts) and read as "a _devices unit suite failed".
//
//   node _tools/scripts/verify/suites-verdict.mjs --lane devices-windows --outcome <the step's outcome> --reports <dir>
//
// It reads the JUnit reports the step's suites wrote (SUITES_JUNIT_DIR) and, on a failed step, says one of:
//   - no test reported a result: an ERROR annotation, "no test ran". The run broke before its tests (the harness, the
//     install, a build), so the lane tested nothing.
//   - tests failed: a warning naming them.
//   - tests ran and none failed, yet the step failed: a warning that a package failed outside its tests (a build, a test
//     file that could not load, a bun run that crashed or stalled), which only the log names.
// A passing step adds its count to the step summary. It always exits 0 once it has read its arguments: whether the lane
// may fail the job is the workflow's call (continue-on-error), not this script's.
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { junitCases } from "./failure-units.mjs";

// Failing tests one annotation names before it counts the rest.
const NAMED = 5;

/** Every test case in the JUnit reports in `dir`, each with the report it came from; none when there is no directory. */
export const reportedCases = (dir) => {
    let names;
    try {
        names = readdirSync(dir)
            .filter((name) => name.endsWith(".xml"))
            .toSorted();
    } catch {
        return { reports: 0, cases: [] };
    }
    const cases = names.flatMap((name) =>
        junitCases(readFileSync(join(dir, name), "utf8")).map((found) => ({ ...found, report: name.replace(/\.xml$/u, "") })),
    );
    return { reports: names.length, cases };
};

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * What `lane`'s suites step said, from its `outcome` and the `reports` and `cases` its suites wrote: `{ level, title,
 * message }`, `level` "error", "warning" or "notice", or undefined when there is nothing to annotate.
 */
export const verdictOf = ({ lane, outcome, reports, cases }) => {
    const failed = cases.filter((found) => found.failed);
    const ran = cases.filter((found) => !found.skipped).length;
    if (outcome === "success") {
        if (reports === 0) {
            return {
                level: undefined,
                title: `${lane}: replayed from turbo's cache`,
                message: "The step passed and no suite wrote a report: every package's result was replayed from turbo's cache of an earlier run.",
            };
        }
        if (ran === 0) {
            return {
                level: "warning",
                title: `${lane}: no test ran`,
                message: `The step passed, but its ${plural(reports, "report")} hold no test that ran: the suites found nothing to run, so this lane tested nothing.`,
            };
        }
        return {
            level: undefined,
            title: `${lane}: ${plural(ran, "test")} passed`,
            message: `${plural(ran, "test")} ran across ${plural(reports, "report")} and none failed.`,
        };
    }
    if (outcome !== "failure") {
        return { level: undefined, title: `${lane}: the suites step was ${outcome}`, message: "" };
    }
    if (ran === 0) {
        return {
            level: "error",
            title: `${lane}: no test ran`,
            message:
                "The suites step failed before any test reported a result, so this lane tested nothing: the harness, the install or a build broke, not a test. " +
                "The log of the step above says where it stopped. The job still passes (the lane is continue-on-error), so this is the only place it shows.",
        };
    }
    if (failed.length > 0) {
        const named = failed.slice(0, NAMED).map(({ file, name, report }) => `${file} › ${name} (${report})`);
        const more = failed.length > NAMED ? `; and ${failed.length - NAMED} more` : "";
        return {
            level: "warning",
            title: `${lane}: ${plural(failed.length, "failing test")}`,
            message: `${plural(failed.length, "test")} of ${ran} failed: ${named.join("; ")}${more}. The log of the step above has each one's output.`,
        };
    }
    return {
        level: "warning",
        title: `${lane}: a suite failed outside its tests`,
        message:
            `${plural(ran, "test")} reported and none failed, yet the step failed: a package's build, a test file that could not load, or a bun run that crashed or stalled. ` +
            "The log of the step above names the package.",
    };
};

// The workflow-command escapes from actions/toolkit's command.ts: data escapes `%`, CR and LF; a property also `:` and `,`.
const escapeData = (text) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const escapeProperty = (text) => escapeData(text).replaceAll(":", "%3A").replaceAll(",", "%2C");

/** The line that says `verdict`: a workflow command inside GitHub Actions, plain text elsewhere; undefined for none. */
export const verdictLine = ({ level, title, message }, env = process.env) => {
    if (level === undefined) {
        return undefined;
    }
    return env.GITHUB_ACTIONS === "true" ? `::${level} title=${escapeProperty(title)}::${escapeData(message)}` : `${level}: ${title}: ${message}`;
};

const main = (argv) => {
    const option = (name) => {
        const at = argv.indexOf(name);
        return at === -1 ? undefined : argv[at + 1];
    };
    const lane = option("--lane");
    const outcome = option("--outcome");
    const dir = option("--reports");
    if (lane === undefined || outcome === undefined || dir === undefined) {
        process.stderr.write("usage: suites-verdict.mjs --lane <name> --outcome <the suites step's outcome> --reports <SUITES_JUNIT_DIR>\n");
        return 2;
    }
    const verdict = verdictOf({ lane, outcome, ...reportedCases(dir) });
    const line = verdictLine(verdict);
    if (line !== undefined) {
        process.stdout.write(`${line}\n`);
    }
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary !== undefined && summary !== "" && verdict.message !== "") {
        appendFileSync(summary, `\n#### ${verdict.title}\n${verdict.message}\n`);
    }
    return 0;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    process.exit(main(process.argv.slice(2)));
}
