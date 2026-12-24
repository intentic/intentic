#!/usr/bin/env node
// Groups the failed steps of the last N completed runs on a branch by `workflow :: job :: failed step`, marking
// runner-only steps (`Set up job`, etc.) as infra; `--logs` adds each failed job's first error line. Reads the GitHub
// API with `GITHUB_TOKEN`/`GH_TOKEN` if set, else anonymously; prints markdown.

import { INFRA_STEP } from "../../constants/src/ci-infra-steps.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) => {
    const at = args.indexOf(name);
    return at === -1 ? fallback : args[at + 1];
};
const repo = option("--repo", "intentic/intentic");
const branch = option("--branch", "main");
const wanted = Number(option("--runs", "100"));
const logs = args.includes("--logs");
const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN;

const ERROR_LINE = /error TS\d+|\bFAIL\b|✗|✘|Error:|error\[E\d+\]|rustfmt|Diff in|ERR_PNPM|exit code \d+/;
const LOG_LINES = 3_000;

// GitHub answers a run's jobs with a 502 now and then (run 36844049361); one such answer among a hundred runs' worth of
// reads is the API's, not this audit's, so a server error is asked again before it fails the job.
const RETRIES = 3;
const api = async (path, init = {}) => {
    let response;
    for (let attempt = 0; ; attempt += 1) {
        response = await fetch(`https://api.github.com${path}`, {
            ...init,
            headers: {
                accept: "application/vnd.github+json",
                "user-agent": "intentic-ci-audit",
                ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
                ...init.headers,
            },
        });
        if (response.status < 500 || attempt >= RETRIES) {
            break;
        }
        await response.body?.cancel();
        await new Promise((resolve) => setTimeout(resolve, 2000 * 2 ** attempt));
    }
    if (!response.ok) {
        throw new Error(`${path}: ${response.status} ${(await response.text()).slice(0, 200)}`);
    }
    return response;
};
const json = async (path) => (await api(path)).json();

// Completed runs on the branch, newest first, across every workflow, up to the count asked for.
const completedRuns = async () => {
    const runs = [];
    for (let page = 1; runs.length < wanted; page += 1) {
        const batch = await json(`/repos/${repo}/actions/runs?branch=${encodeURIComponent(branch)}&status=completed&per_page=100&page=${page}`);
        runs.push(...batch.workflow_runs);
        if (batch.workflow_runs.length < 100) {
            break;
        }
    }
    return runs.slice(0, wanted);
};

// The failed steps of one failed run, as `{ job, step, infra }`, plus the first error line of each job's log.
const failedSteps = async (run) => {
    const { jobs } = await json(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`);
    const found = [];
    for (const job of jobs.filter((one) => one.conclusion === "failure")) {
        const step = job.steps.find((one) => one.conclusion === "failure")?.name ?? "(no failed step: the job itself)";
        let signature;
        if (logs) {
            try {
                const text = await (await api(`/repos/${repo}/actions/jobs/${job.id}/logs`)).text();
                signature = text
                    .split("\n")
                    .slice(0, LOG_LINES)
                    .map((line) => line.replace(/^\S+\s/, "").replace(/\u001b\[[0-9;]*m/g, ""))
                    .find((line) => ERROR_LINE.test(line))
                    ?.trim()
                    .slice(0, 160);
            } catch {
                // Expired logs (past retention) read as no signature, not as a failure here.
            }
        }
        found.push({ job: job.name, step, infra: INFRA_STEP.test(step), signature });
    }
    return found;
};

const runs = await completedRuns();
const failed = runs.filter((run) => run.conclusion === "failure");
const rows = new Map();
for (const run of failed) {
    for (const found of await failedSteps(run)) {
        const key = `${run.name} :: ${found.job} :: ${found.step}`;
        const row = rows.get(key) ?? { key, infra: found.infra, runs: [], signatures: new Map() };
        row.runs.push(run.head_sha.slice(0, 9));
        if (found.signature !== undefined) {
            row.signatures.set(found.signature, (row.signatures.get(found.signature) ?? 0) + 1);
        }
        rows.set(key, row);
    }
}
const table = [...rows.values()].sort((a, b) => b.runs.length - a.runs.length);
const tally = (conclusion) => runs.filter((run) => run.conclusion === conclusion).length;

console.log(`## CI failures on \`${branch}\`: last ${runs.length} completed runs`);
console.log("");
console.log(
    `${failed.length} failed, ${tally("success")} succeeded, ${tally("cancelled")} cancelled.`,
);
if (table.length > 0) {
    console.log("");
    console.log("| runs | workflow :: job :: step | kind | seen in |");
    console.log("|---:|---|---|---|");
    for (const row of table) {
        console.log(
            `| ${row.runs.length} | ${row.key} | ${row.infra ? "infra" : "code"} | ` +
                `${row.runs.slice(0, 6).join(", ")}${row.runs.length > 6 ? ", …" : ""} |`,
        );
    }
    if (logs) {
        console.log("");
        console.log("First error line per step, where the log still exists:");
        console.log("");
        for (const row of table.filter((one) => one.signatures.size > 0)) {
            console.log(`- **${row.key}**`);
            for (const [signature, count] of [...row.signatures].sort((a, b) => b[1] - a[1]).slice(0, 4)) {
                console.log(`  - ${count}× \`${signature.replace(/`/g, "'")}\``);
            }
        }
    }
}
