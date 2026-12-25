import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkPool, editLane, pooledMap } from "./check-pool.mjs";

test("bounded work preserves input order across out-of-order completion", async () => {
    const release = [];
    const begun = [];
    const reading = pooledMap([0, 1, 2], 2, async (value) => {
        begun.push(value);
        await new Promise((resolve) => { release[value] = resolve; });
        return value * 2;
    });
    assert.deepEqual(begun, [0, 1]);
    release[1]();
    await new Promise(setImmediate);
    assert.deepEqual(begun, [0, 1, 2]);
    release[2]();
    release[0]();
    assert.deepEqual(await reading, [0, 2, 4]);
});

test("separate invocations share the machine's slots: any free one is taken, and past them all a run waits", { skip: process.platform !== "linux" }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-pool-test-"));
    const env = { ...process.env, INTENTIC_QUEUE_DIR: dir };
    // Each its own invocation, as two conversations' runs are.
    const launch = () => {
        const [file, args] = checkPool(env).command("sh", ["-c", "echo held; exec cat >/dev/null"]);
        const child = spawn(file, args, { stdio: ["pipe", "pipe", "ignore"] });
        return { child, held: new Promise((resolve) => child.stdout.once("data", () => resolve(child))), ended: new Promise((resolve) => child.once("exit", resolve)) };
    };
    const running = Array.from({ length: checkPool(env).size }, launch);
    try {
        await Promise.all(running.map(({ held }) => held));
        const late = launch();
        running.push(late);
        assert.equal(await Promise.race([late.held, new Promise((resolve) => setTimeout(resolve, 1_000, "waiting"))]), "waiting");
        // The last slot given back, not the first, is the one it takes.
        running.at(-2).child.stdin.end();
        assert.equal(await late.held, late.child);
        late.child.stdin.end();
        assert.equal(await late.ended, 0);
    } finally {
        for (const { child } of running) {
            child.stdin.end();
        }
        await Promise.all(running.map(({ ended }) => ended));
        rmSync(dir, { recursive: true, force: true });
    }
});

test("an edit lane waits for other edit lanes only, never for a whole-tree run's slots", { skip: process.platform !== "linux" }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "check-pool-test-"));
    const env = { ...process.env, INTENTIC_QUEUE_DIR: dir };
    const pool = checkPool(env);
    // Every whole-tree slot held, as a turn's full run holds them.
    const holders = Array.from({ length: pool.size }, () => {
        const [file, args] = pool.command("sh", ["-c", "echo held; exec cat >/dev/null"]);
        const child = spawn(file, args, { stdio: ["pipe", "pipe", "ignore"] });
        return { child, held: new Promise((resolve) => child.stdout.once("data", resolve)), ended: new Promise((resolve) => child.once("exit", resolve)) };
    });
    const lanes = [];
    try {
        await Promise.all(holders.map(({ held }) => held));
        for (let lane = 0; lane < pool.size; lane++) {
            lanes.push(await editLane(env));
        }
        // The lane is full: one more waits until an edit gives its slot back, whichever slot that is.
        let taken = false;
        const waiting = editLane(env).then((release) => {
            taken = true;
            return release;
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
        assert.equal(taken, false);
        lanes.pop()();
        lanes.push(await waiting);
        assert.equal(taken, true);
    } finally {
        for (const release of lanes) {
            release();
        }
        for (const { child } of holders) {
            child.stdin.end();
        }
        await Promise.all(holders.map(({ ended }) => ended));
        rmSync(dir, { recursive: true, force: true });
    }
});
