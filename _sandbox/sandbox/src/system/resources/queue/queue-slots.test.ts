import { WORKSPACE_ROOT } from "@intentic/constants";
import { type HeldSlot, oldestPerSlot, parseWaiter, type QueueWaiter, slotFromFdTarget, summarisePools } from "./queue-slots.js";

/* The pure half: reading a slot out of a descriptor's target, and folding a pipeline's shared descriptors into one
   row per slot. The live half (a real flock, a real fd 9) is queue-slots.integration.test.ts. */

const ROOT = "/tmp/intentic-queue";

test("a descriptor pointing at a slot names its pool and slot", () => {
    expect(slotFromFdTarget(ROOT, `${ROOT}/heavy/slot.1`)).toEqual({ pool: "heavy", slot: "slot.1" });
    expect(slotFromFdTarget(ROOT, `${ROOT}/other-pool/slot.12`)).toEqual({ pool: "other-pool", slot: "slot.12" });
});

test.each([
    ["a descriptor on something else entirely", `${WORKSPACE_ROOT}/intentic/package.json`],
    ["a sibling directory sharing the root's characters", "/tmp/intentic-queue-scratch/heavy/slot.1"],
    ["the root itself", "/tmp/intentic-queue"],
    ["a file directly in the root, with no pool", "/tmp/intentic-queue/slot.1"],
    ["something deeper than pool and slot", "/tmp/intentic-queue/heavy/nested/slot.1"],
    ["a file in a pool that is not a slot", "/tmp/intentic-queue/heavy/notes.txt"],
    ["slot.N with a non-numeric N", "/tmp/intentic-queue/heavy/slot.x"],
    // procfs marks a descriptor whose file was replaced: its lock guards an inode nothing can reach any more.
    ["a deleted slot file", "/tmp/intentic-queue/heavy/slot.1 (deleted)"],
])("%s is not a held slot", (_name, target) => {
    expect(slotFromFdTarget(ROOT, target)).toBeUndefined();
});

const holder = (pool: string, slot: string, pid: number, holderAgeSeconds: number): HeldSlot => ({
    pool,
    slot,
    pid,
    holderAgeSeconds,
    command: `bash -c pnpm test ${pid}`,
    cwd: `${WORKSPACE_ROOT}/intentic`,
});

// The incident's shape: `npx … | tail` put fd 9 in the shell, the writer and the reader, three pids on one slot.
test("a pipeline's shared descriptors fold into one row, keeping the process that took the slot", () => {
    const folded = oldestPerSlot([holder("heavy", "slot.1", 100, 12), holder("heavy", "slot.1", 101, 1_560), holder("heavy", "slot.1", 102, 11)]);
    expect(folded).toEqual([holder("heavy", "slot.1", 101, 1_560)]);
});

test("a pool reports its oldest holder, which is the number a stuck command shows up in", () => {
    const counts = new Map([
        ["heavy", 2],
        ["quiet", 1],
    ]);
    const summary = summarisePools(counts, [holder("heavy", "slot.1", 1, 30), holder("heavy", "slot.2", 2, 1_800)]);
    expect(summary["heavy"]).toMatchObject({
        slots: 2,
        held: 2,
        longestHoldSeconds: 1_800,
        longestHolder: { pid: 2, command: "bash -c pnpm test 2", cwd: `${WORKSPACE_ROOT}/intentic` },
    });
    // A pool with slots and nothing in them still reports, so "no rows" cannot be read as "not measured".
    expect(summary["quiet"]).toEqual({ slots: 1, held: 0, longestHoldSeconds: 0, waiting: 0, longestWaitSeconds: 0 });
});

// Who holds and for whom: the question a waiting conversation asks, answered without a second /proc walk.
test("a pool lists its holders oldest first, by conversation and rule, and stops at a bounded few", () => {
    const named = (slot: string, pid: number, age: number): HeldSlot => ({
        ...holder("heavy", slot, pid, age),
        conversation: `c-${pid}`,
        rule: "bun-test",
    });
    const held = [named("slot.1", 1, 10), named("slot.2", 2, 500), named("slot.3", 3, 40), named("slot.4", 4, 30), named("slot.5", 5, 20)];
    const summary = summarisePools(new Map([["heavy", 5]]), held);
    expect(summary["heavy"]?.holders?.map((row) => row.pid)).toEqual([2, 3, 4, 5]);
    expect(summary["heavy"]?.holders?.[0]).toEqual({
        slot: "slot.2",
        pid: 2,
        holdSeconds: 500,
        conversation: "c-2",
        rule: "bun-test",
        command: "bash -c pnpm test 2",
    });
});

const waiter = (pid: number, waitSeconds: number): QueueWaiter => ({
    pid,
    label: "bun-test",
    conversation: `w-${pid}`,
    waitSeconds,
    command: "bun test",
});

test("a pool counts its waiters and reports the longest wait first", () => {
    const waiters = new Map([["heavy", [waiter(11, 5), waiter(12, 240), waiter(13, 60)]]]);
    const summary = summarisePools(new Map([["heavy", 2]]), [holder("heavy", "slot.1", 1, 300)], waiters);
    expect(summary["heavy"]).toMatchObject({ waiting: 3, longestWaitSeconds: 240 });
    expect(summary["heavy"]?.waiters?.map((row) => row.pid)).toEqual([12, 13, 11]);
});

test("a waiter is read from what queue-run writes, and its wait counted from `since`", () => {
    const written = { pid: 42, label: "bun-test", conversation: "c-7", since: 1_000, command: "bun test src" };
    expect(parseWaiter(written, 1_090)).toEqual({ pid: 42, label: "bun-test", conversation: "c-7", waitSeconds: 90, command: "bun test src" });
    // An empty conversation is a hand call, not a conversation named "".
    expect(parseWaiter({ ...written, conversation: "" }, 1_000)?.conversation).toBeUndefined();
    // A clock that went backwards is no negative wait.
    expect(parseWaiter(written, 900)?.waitSeconds).toBe(0);
});

test.each([
    ["no pid", { since: 1 }],
    ["no since", { pid: 4 }],
    ["a pid that is not a number", { pid: "4", since: 1 }],
    ["pid 0", { pid: 0, since: 1 }],
    ["not an object", "wait"],
    ["nothing", undefined],
])("a waiter entry with %s is dropped", (_name, entry) => {
    expect(parseWaiter(entry, 10)).toBeUndefined();
});
