// Pins the pool's promises: a run takes its share of what is free and no more, what one run holds the next cannot take
// until it is released, nothing about a missing or broken pool ever stops a run, the reserved band is the gates' alone, a
// job's cap holds, and a run that waits for room waits no longer than it was given and keeps what it found.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { acquireAtLeast, acquireSlots, poolOf } from "./test-memory-pool.mjs";

const scratch = mkdtempSync(join(tmpdir(), "test-memory-pool-"));
after(() => rmSync(scratch, { recursive: true, force: true }));
const poolNamed = (name, total, more = {}) => ({ dir: join(scratch, name), total, reserved: 0, gate: false, cap: undefined, waitMs: 0, ...more });

test("the pool is read from the job's variables, and absent without a directory and a size", () => {
    const base = { TEST_SLOTS_DIR: "/x", TEST_SLOTS: "16" };
    assert.deepEqual(poolOf(base), { dir: "/x", total: 16, reserved: 0, gate: false, cap: undefined, waitMs: 0 });
    for (const env of [{}, { TEST_SLOTS_DIR: "/x" }, { TEST_SLOTS: "16" }, { ...base, TEST_SLOTS_DIR: "" }, { ...base, TEST_SLOTS: "0" }, { ...base, TEST_SLOTS: "lots" }]) {
        assert.equal(poolOf(env), undefined, JSON.stringify(env));
    }
    const gate = poolOf({ ...base, TEST_SLOTS_RESERVED: "6", TEST_SLOTS_PRIORITY: "gate", TEST_SLOTS_CAP: "5", TEST_SLOTS_WAIT: "90" });
    assert.deepEqual(gate, { dir: "/x", total: 16, reserved: 6, gate: true, cap: 5, waitMs: 90_000 });
    // A band as large as the pool would leave an open run nothing to try; nonsense reads as unset.
    assert.equal(poolOf({ ...base, TEST_SLOTS_RESERVED: "40" })?.reserved, 15);
    assert.equal(poolOf({ ...base, TEST_SLOTS_CAP: "0" })?.cap, undefined);
    assert.equal(poolOf({ ...base, TEST_SLOTS_WAIT: "soon" })?.waitMs, 0);
    // Under a reserved band only a gate waits.
    assert.equal(poolOf({ ...base, TEST_SLOTS_RESERVED: "6", TEST_SLOTS_WAIT: "90" })?.waitMs, 0);
    assert.equal(poolOf({ ...base, TEST_SLOTS_WAIT: "90" })?.waitMs, 90_000);
});

test("a run takes what it wants while the pool has room, and three quarters of what is free at most", async () => {
    const pool = poolNamed("share", 16);
    const small = await acquireSlots(pool, 4);
    assert.equal(small.slots, 4);
    const greedy = await acquireSlots(pool, 100);
    // 12 free, of which 75% is 9.
    assert.equal(greedy.slots, 9);
    const late = await acquireSlots(pool, 100);
    assert.equal(late.slots, 3);
    const none = await acquireSlots(pool, 100);
    assert.equal(none.slots, 0);
    for (const held of [small, greedy, late, none]) {
        held.release();
    }
});

test("a holder that dies gives its slots back without being asked", async () => {
    const pool = poolNamed("death", 2);
    // Another process takes both slots and is then killed, as a cancelled job's would be.
    const script = `const { acquireSlots } = await import(${JSON.stringify(new URL("./test-memory-pool.mjs", import.meta.url).href)}); const held = await acquireSlots(${JSON.stringify(pool)}, 2); console.log(held.slots); setInterval(() => {}, 1000);`;
    const other = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
    const taken = await new Promise((resolve) => other.stdout.once("data", (chunk) => resolve(Number(String(chunk).trim()))));
    assert.equal(taken, 2);
    assert.equal((await acquireSlots(pool, 2)).slots, 0);
    other.kill("SIGKILL");
    await new Promise((resolve) => other.once("exit", resolve));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const freed = await acquireSlots(pool, 2);
    assert.equal(freed.slots, 2);
    freed.release();
});

test("no pool, no want, or a directory nobody can write holds nothing and never throws", async () => {
    assert.equal((await acquireSlots(undefined, 4)).slots, 0);
    assert.equal((await acquireSlots(poolNamed("zero", 4), 0)).slots, 0);
    assert.equal((await acquireSlots({ dir: "/proc/no-such-pool", total: 4 }, 4)).slots, 0);
});

test("a run that is not a gate never takes the reserved band, and a gate run takes it first", async () => {
    const dir = "reserved";
    const open = poolNamed(dir, 8, { reserved: 4 });
    const gate = poolNamed(dir, 8, { reserved: 4, gate: true });
    const holders = [];
    try {
        // 4 open slots, of which 75% is 3, then the last one.
        holders.push(await acquireSlots(open, 100));
        assert.equal(holders[0].slots, 3);
        holders.push(await acquireSlots(open, 100));
        assert.equal(holders[1].slots, 1);
        assert.equal((await acquireSlots(open, 100)).slots, 0);
        // Every open slot is held, so all the gate run gets is the band, untouched: three quarters of its four.
        holders.push(await acquireSlots(gate, 100));
        assert.equal(holders[2].slots, 3);
    } finally {
        for (const held of holders) {
            held.release();
        }
    }
});

test("a run short of what it needs waits for room, keeps what it had, and stops at what it wanted", async () => {
    const pool = poolNamed("wait", 8, { waitMs: 60_000 });
    const hog = await acquireSlots(pool, 6);
    assert.equal(hog.slots, 6);
    setTimeout(() => hog.release(), 300);
    // 2 free at first, of which 75% rounds up to 2; the hog's 6 come back 300 ms in.
    const held = await acquireAtLeast(pool, 6, 4, { pollMs: 100 });
    assert.ok(held.slots >= 4, `held ${String(held.slots)}`);
    assert.ok(held.slots <= 6);
    assert.ok(held.waitedMs > 0);
    assert.ok(held.waitedMs < 60_000, "it stopped waiting once it had enough");
    held.release();
});

test("a wait runs out at the pool's limit and the run goes ahead with what it holds", async () => {
    const pool = poolNamed("timeout", 4, { waitMs: 400 });
    const hog = await acquireSlots(pool, 4);
    assert.equal(hog.slots, 3);
    const held = await acquireAtLeast(pool, 4, 4, { pollMs: 100 });
    assert.equal(held.slots, 1);
    assert.ok(held.waitedMs >= 350);
    held.release();
    hog.release();
});

test("a run that has what it needs, or all its cap allows, never waits", async () => {
    const quiet = await acquireAtLeast(poolNamed("nowait", 8, { waitMs: 60_000 }), 2, 0);
    assert.deepEqual([quiet.slots, quiet.waitedMs], [2, 0]);
    quiet.release();
    const capped = await acquireAtLeast(poolNamed("capwait", 16, { cap: 4, waitMs: 60_000 }), 9, 9);
    assert.deepEqual([capped.slots, capped.waitedMs], [4, 0]);
    capped.release();
});
