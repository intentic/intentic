import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// The wrapper runs its command with or without a pool, holds what the pool gives while it runs, and exits as it did.

const WRAPPER = join(import.meta.dirname, "with-test-slots.mjs");

const run = (args, env = {}) => {
    // The job's own pool settings (CI sets TEST_SLOTS_WAIT, _RESERVED, _CAP, _PRIORITY) stay out: with them a run
    // here waits on the job's pool rules for slots it can never get, past the timeout.
    const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("TEST_SLOTS")));
    return spawnSync(process.execPath, [WRAPPER, ...args], { env: { ...base, ...env }, encoding: "utf8", timeout: 20_000 });
};

test("without a pool it only runs the command, and exits with its code", () => {
    const result = run(["7", "--", "sh", "-c", "echo ran; exit 3"]);
    assert.equal(result.status, 3);
    assert.equal(result.stdout, "ran\n");
    assert.doesNotMatch(result.stderr, /test-memory pool/u);
});

test("with a pool it holds the slots asked while the command runs", () => {
    const dir = mkdtempSync(join(tmpdir(), "with-test-slots-"));
    const result = run(["2", "--", "sh", "-c", "exit 0"], { TEST_SLOTS_DIR: dir, TEST_SLOTS: "4" });
    assert.equal(result.status, 0);
    assert.match(result.stderr, /test-memory pool: holding 2 of the 2 GiB asked for sh/u);
});

test("a malformed call is refused before anything runs", () => {
    assert.equal(run(["seven", "--", "true"]).status, 2);
    assert.equal(run(["7", "true"]).status, 2);
});
