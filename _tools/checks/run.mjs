#!/usr/bin/env node
// Runs the checks manifest.mjs lists, needing only node and git, no install: the rules that judge one file at a time
// together (lib/file-rules.mjs), those that parse with an install's parsers in one child and the rest in another, and
// every other check as a child of its own. Exit code follows each check's `gate`: a `code` failure always fails the
// run; a `tidy` one does too unless `--tidy=warn`, used where many hands are moving the tree at once.
//
// `--report` is what CI runs: only a check ci-gates.mjs lists in CI_BLOCKING fails the run, and every other finding is
// reported, printed as before and also written as warning annotations on the lines it names and a block in the job's
// step summary (lib/ci-report.mjs), so a style or wording finding stays visible without failing main.
//
// `--base <commit>` charges a file rule only with what the tree added to that commit; a whole-tree check has no such
// reading, and its caller compares two runs (_tools/scripts/verify/). Without a base, a rule main holds findings of
// counts them and passes, and `--standing` lists them instead. `--paths a,b,c` asks the file rules alone, about those
// files: the turn check's question, narrower rather than cheaper, since it vouches for nothing it did not read.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { repoRoot } from "../constants/src/node.mjs";
import { blocksCi, CI_REPORTED } from "./ci-gates.mjs";
import { CHECKS } from "./manifest.mjs";
import { checkPool, editLane, pooledMap } from "./lib/check-pool.mjs";
import { createReporter } from "./lib/ci-report.mjs";
import { cacheCompiles } from "./lib/compile-cache.mjs";
import { judgeFiles } from "./lib/file-rules.mjs";

// Before the rules load: under `--paths` they are imported into this process, and every run starts its own node.
cacheCompiles();

const here = import.meta.dirname;
const root = repoRoot(import.meta.url);
const args = process.argv.slice(2);
const option = (name) => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : (args[at + 1] ?? "").split(",").filter(Boolean);
};
// `--name=value` flags, for the two that take one word.
const setting = (name) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);

if (args.includes("--list")) {
    for (const check of CHECKS) {
        console.log(`${check.id.padEnd(20)} ${check.needs.padEnd(13)} ${check.gate.padEnd(5)} ${(check.scoped === true ? "per-file" : "whole-tree").padEnd(11)} ${check.about}`);
    }
    process.exit(0);
}

const only = option("--only");
const skip = new Set(option("--skip") ?? []);
const gate = setting("--gate");
const tidyWarns = setting("--tidy") === "warn";
const reportOnly = args.includes("--report");
const json = args.includes("--json");
const every = args.includes("--standing");
const base = option("--base")?.[0];
// Repo-relative paths to judge. Present and empty is a real answer (nothing this run can judge), not a request for the
// whole tree, so this keeps `[]` rather than collapsing it to `undefined`.
const paths = args.includes("--paths") ? option("--paths").map((path) => (path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path)) : undefined;
const unknown = [...(only ?? []), ...skip].filter((id) => !CHECKS.some((check) => check.id === id));
if (unknown.length > 0) {
    console.error(`checks: no such check ${unknown.join(", ")} (see --list)`);
    process.exit(2);
}
if (gate !== undefined && gate !== "code" && gate !== "tidy") {
    console.error(`checks: --gate takes code or tidy, not ${gate}`);
    process.exit(2);
}
const selected = CHECKS.filter(
    (check) =>
        (only === undefined || only.includes(check.id)) &&
        !skip.has(check.id) &&
        (gate === undefined || check.gate === gate) &&
        (paths === undefined || check.scoped === true),
);
// `measured: false` is exit 2 (lib/report.mjs's cannotMeasure) or a process that never started: the check did not
// judge the tree, so nothing it printed is a finding about the tree and no caller may treat it as one.
const resultOf = (check, started, { code, stdout, stderr }) => ({
    id: check.id,
    file: check.file,
    gate: check.gate,
    ok: code === 0,
    measured: code !== 2,
    stdout,
    stderr,
    ms: Date.now() - started,
});

// The whole-tree runs' slots; a `--paths` run takes its own lane instead (`scoped`, below).
const pool = paths === undefined ? checkPool() : undefined;
const spawned = (slot, file, argv) =>
    new Promise((resolve) => {
        const [command, wrapped] = pool.command(slot, process.execPath, [join(here, file), ...argv]);
        const child = spawn(command, wrapped, {
            stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => (stdout += chunk));
        child.stderr.on("data", (chunk) => (stderr += chunk));
        child.on("error", (error) => resolve({ code: 2, stdout, stderr: `${stderr}${error.message}\n` }));
        child.on("close", (code) => resolve({ code, stdout, stderr }));
    });
const run = async (check, slot) => {
    const started = Date.now();
    return [resultOf(check, started, await spawned(slot, check.file, []))];
};

// Some of the file rules of a whole-tree run, in one child: a rule holds the process it runs in, and the other checks'
// output has to be read meanwhile. A child that died without its verdicts measured nothing.
const runRules = async (checks, slot) => {
    const argv = ["--only", checks.map(({ id }) => id).join(","), ...(base === undefined ? [] : ["--base", base]), ...(every ? ["--standing"] : [])];
    const started = Date.now();
    const { stdout, stderr } = await spawned(slot, "file-rules.mjs", argv);
    try {
        return JSON.parse(stdout);
    } catch {
        return checks.map((check) => resultOf(check, started, { code: 2, stdout: "", stderr }));
    }
};

const wholeTree = async () => {
    const rules = [...Map.groupBy(selected.filter((check) => check.scoped === true), ({ needs }) => needs).values()];
    const others = selected.filter((check) => check.scoped !== true).map((check) => (slot) => run(check, slot));
    const jobs = [...rules.map((group) => (slot) => runRules(group, slot)), ...others];
    const verdicts = (await pooledMap(jobs, pool.size, (job, slot) => job(slot))).flat();
    const place = new Map(selected.map(({ id }, at) => [id, at]));
    return verdicts.toSorted((a, b) => place.get(a.id) - place.get(b.id));
};

// A `--paths` run judges a file or a few: in this one process, in a lane of its own rather than behind the whole-tree
// runs' slots (`editLane`).
const scoped = async () => {
    const release = await editLane();
    try {
        return await judgeFiles({ checks: selected, root, paths, base, every });
    } finally {
        release();
    }
};

const started = Date.now();
const results = paths === undefined ? await wholeTree() : await scoped();
// A failure that refuses rather than merely reports: every code failure, and a tidy one unless `--tidy=warn`. A check
// that could not measure refuses where a tidy one does and nowhere else — it is not evidence the tree is broken, so it
// must not stop a push or a turn, but it cannot be silent either, or the gate quietly stops testing what it was for.
// Under `--report` the question is CI's alone: a measured failure of a blocking check, and nothing else.
const refuses = (result) =>
    !result.ok && (reportOnly ? result.measured && blocksCi(result.id) : !tidyWarns || (result.measured && result.gate === "code"));
const reporter = createReporter();
// A reported finding, said where CI shows it: annotations on its lines and a block in the step summary.
const report = (result, why) => {
    const lines = `${result.stderr}${result.stdout}`.split("\n").filter((line) => line.trim() !== "");
    reporter.annotate(result.id, lines);
    reporter.summary(`${result.id} (${result.file})`, why, lines);
};
const seconds = ((Date.now() - started) / 1000).toFixed(1);

// `process.exitCode`, not `process.exit`: stdout to a pipe is async, so exiting immediately can truncate a large result
// and have the caller misread a real failure as unmeasurable.
if (json) {
    console.log(JSON.stringify(results));
    process.exitCode = results.some(refuses) ? 1 : 0;
} else {
    for (const result of results) {
        if (result.ok) {
            process.stdout.write(result.stdout);
        } else if (!result.measured) {
            process.stderr.write(`\n? ${result.id} (${result.file}) COULD NOT MEASURE, so this run vouches for nothing it covers — this is about the check, not the tree\n${result.stderr}${result.stdout}`);
            if (reportOnly) {
                reporter.summary(`${result.id} (${result.file})`, "could not measure, so this run vouches for nothing it covers: the check needs a look, the tree is not accused");
            }
        } else if (refuses(result)) {
            process.stderr.write(`\n✗ ${result.id} (${result.file})\n${result.stderr}${result.stdout}`);
        } else if (reportOnly) {
            const why = `reported, not failed: ${CI_REPORTED[result.id] ?? "not a check CI blocks on"}`;
            process.stderr.write(`\n⚠ ${result.id} (${result.file}), ${why}\n${result.stderr}${result.stdout}`);
            report(result, why);
        } else {
            process.stderr.write(`\n⚠ ${result.id} (${result.file}), a tidy rule: worth fixing, not what stops this run\n${result.stderr}${result.stdout}`);
        }
    }
    // Three outcomes, counted once each: a check that could not measure is neither a pass nor a tidy finding, and
    // counting it as both is how a broken tool reads as a dirty tree in the one line most readers stop at.
    const unmeasured = results.filter((result) => !result.measured);
    const failed = results.filter((result) => result.measured && refuses(result));
    const warned = results.filter((result) => result.measured && !result.ok && !refuses(result));
    const named = (label, group) => (group.length === 0 ? "" : `, ${group.length} ${label} (${group.map(({ id }) => id).join(", ")})`);
    const summary =
        `${results.filter(({ ok }) => ok).length} passed${ 
        named(reportOnly ? "reported" : `tidy warning${warned.length === 1 ? "" : "s"}`, warned) 
        }${named("unmeasured", unmeasured)}`;
    // An unmeasured check refuses where a tidy one does (see `refuses`), and says so in its own words: "failed" would
    // claim it looked.
    const stops = [...failed, ...unmeasured.filter(refuses)];
    if (stops.length > 0) {
        console.error(`\nchecks: ${stops.length} of ${results.length} stopped this run in ${seconds}s: ${stops.map(({ id }) => id).join(", ")}; ${summary}`);
        process.exitCode = 1;
    } else {
        console.log(`checks: ${summary} in ${seconds}s`);
    }
}
