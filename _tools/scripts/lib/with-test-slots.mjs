#!/usr/bin/env node
// node _tools/scripts/lib/with-test-slots.mjs <GiB> -- <command> [args…]: runs the command while holding up to <GiB>
// one-GiB slots of the host's test-memory pool (test-memory-pool.mjs), so the test suites of the other jobs on the same
// host size their workers around it. For a step that is not a test but weighs as much as several: one vue-tsc of the
// editor or the demo reaches 6 to 7 GB, and two of them in two verify groups, with the tests the pool sized as if they
// were not there, held omen's containers at their memory cap for 36 minutes on 2026-12-09 (docs/ops/ci-runner.md). It
// asks as a test run does (acquireAtLeast: what the pool's share and cap allow, waiting up to TEST_SLOTS_WAIT for all of
// it) and then runs whatever it got, so the wrapper never fails a step. Without a pool (a laptop, a sandbox) it only runs
// the command. The exit code is the command's.

import { spawn } from "node:child_process";
import { acquireAtLeast, poolOf } from "./test-memory-pool.mjs";

const [wantArg, dashes, command, ...args] = process.argv.slice(2);
const want = Number(wantArg);
if (!Number.isInteger(want) || want < 1 || dashes !== "--" || command === undefined) {
    console.error("usage: with-test-slots.mjs <GiB> -- <command> [args…]");
    process.exit(2);
}

const pool = poolOf();
const held = pool === undefined ? undefined : await acquireAtLeast(pool, want, want);
if (held !== undefined) {
    const waited = held.waitedMs > 0 ? ` after waiting ${Math.round(held.waitedMs / 1000)}s` : "";
    console.error(`test-memory pool: holding ${held.slots} of the ${want} GiB asked for ${command}${waited}`);
}

const child = spawn(command, args, { stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => child.kill(signal));
}
child.on("error", (error) => {
    console.error(`with-test-slots: could not start ${command}: ${error.message}`);
    held?.release();
    process.exit(127);
});
child.on("exit", (code, signal) => {
    held?.release();
    process.exit(code ?? (signal === null ? 0 : 1));
});
