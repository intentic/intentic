#!/usr/bin/env node
// THE HARNESS LEDGER: what the sandbox runs and says around an agent, what each piece costs, and what it buys, measured
// from the records the sandbox already keeps, with no model in the loop. One dated Markdown page and one JSON file per
// run, in a folder of their own, each with the change since the run before. "The harness ledger" in _tools/scripts/README.md
// says what it reads and how each number is defined.
//   node _tools/scripts/ledger/ledger.mjs [--days 14] [--until <ISO>] [--out <dir>] [--history <dir>] [--sessions <dir>]
//                                         [--stdout] [--no-write]
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HISTORY_ROOT, STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { repoRoot } from "../../constants/src/node.mjs";
import { missingAs } from "./read.mjs";
import { markdownOf } from "./report.mjs";
import { runLedger } from "./run.mjs";

const DAY_MS = 86_400_000;
const args = process.argv.slice(2);
const option = (name, fallback) => {
    const at = args.indexOf(name);
    return at === -1 ? fallback : args[at + 1];
};

const until = option("--until") === undefined ? Date.now() : Date.parse(option("--until"));
const days = Number(option("--days", "14"));
const records = join(WORKSPACE_ROOT, STATE_DIR, "records");
const out = option("--out", join(records, "harness-ledger"));

/** The newest earlier run in `dir` whose file is not `name`, parsed; undefined when there is none. */
const previousRun = (dir, name) => {
    let names;
    try {
        names = readdirSync(dir);
    } catch (error) {
        names = missingAs(error, []);
    }
    const earlier = names.filter((file) => /^\d{4}-\d{2}-\d{2}\.json$/u.test(file) && file < name).toSorted();
    if (earlier.length === 0) {
        return undefined;
    }
    const file = join(dir, earlier.at(-1));
    try {
        return JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
        // A previous run left broken: say so, and compare with nothing rather than stop this one.
        if (!(error instanceof SyntaxError)) {
            throw error;
        }
        console.error(`ledger: ${file} is not JSON (${error.message}); this run is compared with nothing`);
        return undefined;
    }
};

const ledger = await runLedger({
    since: until - days * DAY_MS,
    until,
    repoRoot: repoRoot(import.meta.url),
    checksFile: join(STATE_DIR, "checks.json"),
    sessionsRoot: option("--sessions", join(records, "sessions", "claude", "projects", "-work")),
    historyRoot: option("--history", HISTORY_ROOT),
});
const name = `${new Date(until).toISOString().slice(0, 10)}.json`;
const markdown = markdownOf(ledger, previousRun(out, name));
if (args.includes("--stdout")) {
    process.stdout.write(markdown);
}
if (!args.includes("--no-write")) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, name), `${JSON.stringify(ledger, null, 1)}\n`);
    writeFileSync(join(out, name.replace(/\.json$/u, ".md")), markdown);
    process.stderr.write(`ledger: wrote ${join(out, name.replace(/\.json$/u, ".md"))} and its .json\n`);
    // What failing tests turned out to be is read from runs that are kept for 30 days: read weekly, no catch is lost.
    const worth = join(repoRoot(import.meta.url), "_tools", "testing", "bin", "worth.mjs");
    const { status, stdout, stderr } = spawnSync(process.execPath, [worth, "--history"], { encoding: "utf8" });
    process.stderr.write(status === 0 ? stdout : `ledger: the history of test failures was not read: ${stderr.trim()}\n`);
}
