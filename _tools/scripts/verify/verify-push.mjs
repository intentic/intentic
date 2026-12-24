// The linter over the files a push changed, for CI's `preflight` job: `verify-push.mjs --base <sha>`, the commit the push is
// measured against. What it finds is reported and never fails the job: warning annotations on the lines it names and a
// block in the job's step summary (checks/lib/ci-report.mjs). The checks are the `checks/run.mjs --report` step's, before
// this one; by hand, verify-turn.mjs judges a branch with them and `pnpm lint` runs the linter.
// Exits 1 only when the range cannot be read.
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { createReporter } from "../../checks/lib/ci-report.mjs";
import { repoRoot } from "../../constants/src/node.mjs";
import { LINTABLE } from "../../oxlint/added.mjs";
import { git } from "../lib/git.mjs";
import { LINT_COMMAND, runLint } from "./measure-change.mjs";

const root = repoRoot(import.meta.url);
const [flag, base] = process.argv.slice(2);
const listing = flag === "--base" && base !== undefined ? git(root, "diff", "--name-only", "-z", base, "HEAD") : undefined;
if (listing === undefined) {
    console.error(`verify-push: --base ${base ?? ""} names no commit this clone holds, so the push cannot be measured`);
    process.exit(1);
}
const files = listing.split("\0").filter((path) => LINTABLE.has(extname(path)) && existsSync(join(root, path)));
const { ran, findings, why = "it did not start" } = runLint(root, files);
const lines = findings.map(({ text }) => text);
const verdict = ran ? `${lines.length} finding(s) on the ${files.length} file(s) this push changes` : `could not run: ${why}`;
console.error([...lines, `verify-push: lint: ${verdict}`].join("\n"));
if (!ran || lines.length > 0) {
    const reporter = createReporter();
    reporter.annotate("lint", lines);
    reporter.summary("lint", `${verdict} · ${LINT_COMMAND}`, lines);
}
