#!/usr/bin/env node
// The child process a whole-tree run judges the file rules in (run.mjs): `--only <ids>`, `--base` and `--standing` as
// there, the verdicts to stdout as JSON. Run by hand, `run.mjs --only <ids>` prints them to be read.
import { repoRoot } from "../constants/src/node.mjs";
import { cacheCompiles } from "./lib/compile-cache.mjs";
import { judgeFiles } from "./lib/file-rules.mjs";
import { CHECKS } from "./manifest.mjs";

cacheCompiles();
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const ids = new Set(option("--only").split(","));
const verdicts = await judgeFiles({ checks: CHECKS.filter(({ id }) => ids.has(id)), root: repoRoot(import.meta.url), base: option("--base"), every: args.includes("--standing") });
process.stdout.write(JSON.stringify(verdicts));
