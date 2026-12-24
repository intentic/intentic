// Pins the sizing rule: what the free memory affords, split with the jobs sharing the machine, capped by the cpus, never
// fewer than one, and a caller's own value kept.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hostJobs, leastSlots, maxWorkers, standaloneWorkers, testWorkers, typecheckConcurrency, wantedWorkers, workersFor, workersForSlots } from "./test-workers.mjs";

const GIB = 1024 ** 3;
const CORES = 16;

test("workers follow the free memory, capped by the cpus, one at least", () => {
    for (const [free, cores, workers] of [
        [1, CORES, 1],
        [24, CORES, 2],
        [24, 1, 1],
        [256, CORES, CORES],
    ]) {
        assert.equal(workersFor(free * GIB, cores), workers);
    }
    assert.deepEqual([2, 16, 64].map((free) => standaloneWorkers(free * GIB, 8, 1)), [1, 2, 8]);
    assert.deepEqual([1, 5, 64].map((free) => typecheckConcurrency(free * GIB, 1)), [1, 2, 4]);
});

// The regression that took the fleet down: six jobs on one 26 GB box, each sizing itself as though the box were its
// own, is ~144 bun workers where the memory affords 24.
test("the box is divided by the jobs sharing it, never handed to each of them whole", () => {
    assert.equal(workersFor(256 * GIB, CORES, 6), 3);
    assert.equal(workersFor(26 * GIB, CORES, 6), 1);
    assert.equal(standaloneWorkers(64 * GIB, 8, 6), 1);
    assert.equal(typecheckConcurrency(12 * GIB, 2), 3);
    assert.deepEqual(["6", "", "0", "not a number", undefined].map((raw) => hostJobs({ CI_HOST_JOBS: raw })), [6, 1, 1, 1, 1]);
});

test("from a pool, a run wants a worker per twenty files within the cores and the cap, and starts those its slots pay for", () => {
    assert.deepEqual([0, 20, 21, 875].map((files) => wantedWorkers(files, 6)), [1, 1, 2, 6]);
    assert.deepEqual([undefined, "8", "64", "0"].map((most) => maxWorkers({ TEST_WORKERS_MAX: most }, CORES)), [6, 8, CORES, 6]);
    assert.deepEqual([0, 2, 12, 100].map((slots) => workersForSlots(slots, 3, 6)), [1, 1, 4, 6]);
    // The web: 877 files want 6 workers of 3 slots, and wait for 3 of them. One or two workers is never worth a wait.
    assert.deepEqual([leastSlots(6, 3), leastSlots(5, 2), leastSlots(2, 3)], [9, 6, 0]);
});

test("a caller's own TEST_WORKERS wins, and an empty one is unset", () => {
    assert.equal(testWorkers({ TEST_WORKERS: "2" }, 16 * GIB), "2");
    assert.equal(testWorkers({ TEST_WORKERS: "" }, 2 * GIB), "1");
});
