#!/usr/bin/env node
// Asks a base commit the checks it will likely be asked about while the tree's own checks still run (verify-turn.mjs), in
// a process of its own, as taking a snapshot and running checks in it block the one they run in. The answers go where
// reportsAt keeps every one, which is where the caller then finds them; nothing is printed.
// Usage: node ask-base.mjs <root> <commit> <answer by, epoch ms> <check>...
import { reportsAt } from "./check-snapshot.mjs";

const [root, rev, until, ...ids] = process.argv.slice(2);
reportsAt(root, rev, ids, { until: Number(until) });
