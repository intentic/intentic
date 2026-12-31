// Pins that a job's Blood store is its runner's and its Blood's own, is handed to the next steps, and starts again over its cap.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("blood-stores.sh", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "blood-stores-"));
after(() => rmSync(root, { recursive: true, force: true }));

const pins = readFileSync(fileURLToPath(new URL("../../blood/pins.env", import.meta.url)), "utf8");
const version = /^BLOOD_VERSION=(.+)$/mu.exec(pins)[1];
const stores = join(root, `blood-${version}-worker-3-target`);
const kept = join(stores, "verdicts");
const run = (cap, runner = "worker-3", job) => {
    const env = join(root, "env");
    writeFileSync(env, "");
    const args = job ? [script, join(root, "release"), job] : [script, root];
    execFileSync("bash", args, { env: { ...process.env, RUNNER_NAME: runner, GITHUB_ENV: env, BLOOD_STORES_CAP_MB: cap } });
    return readFileSync(env, "utf8");
};

test("the store is the runner's own and is kept between jobs", () => {
    assert.equal(run("5120"), `BLOOD_STORES=${stores}\n`);
    writeFileSync(kept, Buffer.alloc(3 * 1024 * 1024, 1));
    run("5120");
    assert.ok(existsSync(kept));
});

test("a store over its cap starts again", () => {
    assert.equal(run("1"), `BLOOD_STORES=${stores}\n`);
    assert.ok(existsSync(stores) && !existsSync(kept));
});

test("release stores follow the job across runners, isolated by job, version and volume", () => {
    const dir = join(root, "release", `blood-${version}-ic-build-target`);
    const file = join(dir, "compiled");
    const first = run("5120", "worker-3", "ic-build");
    assert.equal(first, `BLOOD_STORES=${dir}\n`);
    writeFileSync(file, Buffer.alloc(3 * 1024 * 1024, 1));
    assert.equal(run("5120", "worker-4", "ic-build"), first);
    assert.notEqual(run("5120", "worker-3", "host-binaries"), first);
    assert.notEqual(run("5120", "ic-build"), first);
    assert.ok(existsSync(file));
    run("1", "worker-4", "ic-build");
    assert.ok(!existsSync(file));
});
