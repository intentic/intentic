import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sampledTurboHits } from "./cache-audit.mjs";

const hit = (name) => ({ taskId: `pkg#${name}`, package: "pkg", task: name, cache: { status: "HIT" } });
const MISS = { taskId: "pkg#miss", package: "pkg", task: "miss", cache: { status: "MISS" } };

test("the sample is hits alone, the same for a run whatever order its summary lists them in", () => {
    const tasks = [hit("a"), hit("b"), hit("c"), MISS];
    const ids = (listed) => sampledTurboHits({ tasks: listed }, 2, "run", "attempt").map((task) => task.taskId);
    assert.equal(ids(tasks).length, 2);
    assert.deepEqual(ids(tasks), ids(tasks.toReversed()));
    assert.deepEqual(sampledTurboHits({ tasks: [MISS] }, 2), []);
});

test("a sampled hit that fails when run again fails the audit; a run that wrote no summary audits nothing and passes", (t) => {
    const root = mkdtempSync(join(tmpdir(), "cache-audit-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const audit = () => spawnSync(process.execPath, [join(import.meta.dirname, "cache-audit.mjs"), "runs"], { cwd: root, encoding: "utf8", env: { ...process.env, CACHE_RUN_STARTED: "0" } });
    assert.equal(audit().status, 0);
    // A turbo that fails `bad` and passes everything else.
    mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
    mkdirSync(join(root, "runs"));
    writeFileSync(join(root, "node_modules/.bin/turbo"), '#!/bin/sh\n[ "$2" != bad ]\n');
    chmodSync(join(root, "node_modules/.bin/turbo"), 0o755);
    for (const [task, status] of [["good", 0], ["bad", 1]]) {
        writeFileSync(join(root, "runs/run.json"), JSON.stringify({ tasks: [hit(task), MISS] }));
        assert.equal(audit().status, status, task);
    }
});
