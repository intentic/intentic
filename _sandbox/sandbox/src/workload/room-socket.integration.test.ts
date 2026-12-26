import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askFree, askRoom, type MemoryReading } from "@intentic/constants/memory-room";
import { fileCommandPeaks } from "../system/resources/queue/command-peaks.js";
import { createPeakWatch } from "../system/resources/queue/peak-watch.js";
import { fakePeakProc, PAGE_BYTES, queuedCmdline } from "../system/resources/queue/peak-watch.testing.js";
import { createResourceBudget, type ResourceBudget } from "./resource-budget.js";
import { type CommandPeaks, type RoomSocket, startRoomSocket } from "./room-socket.js";

/* The room socket over a real Unix socket, asked the way queue-run asks it (memory-room): its answer has to be the
   verdict the same budget gives in process, or a heavy command and a turn would be judged by two policies again. */

const GIB = 1024 ** 3;
const box = (limitGib: number, usedGib: number): MemoryReading => ({
    limitBytes: limitGib * GIB,
    usedBytes: usedGib * GIB,
    swapBytes: 0,
    stallPercent: 0,
    oomKills: undefined,
});

const budgetOn = (reading: MemoryReading): ResourceBudget => createResourceBudget({ read: async () => reading, sampleMs: 0, waitIntervalMs: 5 });

let dir: string;
let socket: RoomSocket | undefined;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "room-socket-"));
});

afterEach(async () => {
    await socket?.close();
    socket = undefined;
    await rm(dir, { recursive: true, force: true });
});

const serve = async (budget: ResourceBudget, peaks?: CommandPeaks): Promise<string> => {
    const path = join(dir, "room.sock");
    socket = await startRoomSocket(budget, { warn: () => {} }, { path, peaks });
    return path;
};

test.each([
    ["roomy", box(16, 4)],
    ["short", box(16, 14.5)],
] as const)("on a %s box the socket answers what the budget decides in process", async (_case, reading) => {
    const socketPath = await serve(budgetOn(reading));
    const asked = await askRoom({ workload: "toolchain", waitSeconds: 0, socketPath });
    const inProcess = await budgetOn(reading).admit({ workload: "toolchain", attended: false, where: "local" });
    expect(asked.source).toBe("daemon");
    expect(asked.verdict).toBe(inProcess.verdict);
});

test("an admission over the socket is held in the same ledger as a turn's", async () => {
    const budget = budgetOn(box(16, 12));
    const socketPath = await serve(budget);
    expect((await askRoom({ workload: "toolchain", waitSeconds: 0, socketPath })).verdict).toBe("run");
    expect((await budget.snapshot()).reservedBytes).toBe(GIB);
    expect(await askFree({ socketPath })).toEqual({ freeBytes: 3 * GIB, source: "daemon" });
});

// A budget whose reading has room only from its `after`-th look on, a little over a second apart on its own clock.
const roomAfter = (short: MemoryReading, roomy: MemoryReading, after: number): ResourceBudget => {
    let looks = 0;
    let at = 0;
    return createResourceBudget({ read: async () => ((looks += 1) > after ? roomy : short), sampleMs: 0, waitIntervalMs: 1, now: () => (at += 1_100) });
};

test("a wait asked over the socket is held there until the room comes", async () => {
    const socketPath = await serve(roomAfter(box(16, 15), box(16, 4), 5));
    const asked = await askRoom({ workload: "toolchain", waitSeconds: 60, socketPath });
    expect(asked).toMatchObject({ verdict: "run", source: "daemon" });
    expect(asked.waitedMs).toBeGreaterThan(0);
});

// 2026-11-17, the shinobi-society audit: waits sat out their two minutes and printed only how much was free.
test("a wait over the socket that cannot help is given up early, with why it waited and what is still short", async () => {
    let at = 0;
    const budget = createResourceBudget({ read: async () => box(10, 8.5), sampleMs: 0, waitIntervalMs: 1, now: () => (at += 1_100) });
    const socketPath = await serve(budget);
    const asked = await askRoom({ workload: "toolchain", waitSeconds: 600, socketPath });
    const short = "Sandbox memory is low: 8.5 GiB of 10.0 GiB used";
    expect(asked).toMatchObject({ verdict: "refuse", source: "daemon", stuck: true, decision: "start", diagnosis: short, waitedFor: short });
    expect(asked.waitedMs).toBeLessThan(600_000);
});

test("a class the budget does not know is refused, and the caller falls back to the formula", async () => {
    const socketPath = await serve(budgetOn(box(16, 4)));
    // @ts-expect-error: the point is a class no WorkloadClass names.
    const asked = await askRoom({ workload: "spaceship", waitSeconds: 0, socketPath, read: () => box(16, 4) });
    expect(asked.source).toBe("formula");
});

/* (2026-11-22, the shinobi-society audit) A COMMAND MEASURED HEAVIER THAN ITS RULE SAYS. The owner's table priced every
   cargo command at 512 MiB (`targeted`); `cargo test -p integra-render` ran a test binary that peaked at 7 to 13.5 GB and
   was killed by the memory guard, again and again, after the gate admitted it beside other work. */
const MIB = 1024 ** 2;
const KEY = "cargo-verify @shinobi-society: cargo test --lib -p integra-render";
const COMMAND = "cargo test --lib -p integra-render";
const SIGNATURE = { key: KEY, command: COMMAND, start: 10 };

// Learned peaks from a table, every process found where it was named, run under the parents `parents` lists (none
// otherwise), and nothing measured.
const knownPeaks = (peakBytes: Record<string, number>, parents: ReadonlyMap<number, readonly number[]> = new Map(), family: readonly number[] = []): CommandPeaks => ({
    learned: async (key) => (peakBytes[key] === undefined ? undefined : { command: COMMAND, peakBytes: peakBytes[key], runs: 2 }),
    family: async () => family,
    resolve: async (pid) => pid,
    ancestors: async (pid) => parents.get(pid) ?? [],
    watch: async () => undefined,
    stop: () => undefined,
});

test("a command measured heavier than its rule's price is held at its peak with the margin, and the answer says why", async () => {
    const budget = budgetOn(box(18, 4));
    const socketPath = await serve(budget, knownPeaks({ [KEY]: 9.7 * GIB }));
    const asked = await askRoom({ workload: "toolchain", waitSeconds: 0, socketPath, size: "targeted", signature: SIGNATURE });
    const priced = Math.ceil((9.7 * GIB * 1.15) / MIB) * MIB;
    expect(asked).toMatchObject({ verdict: "run", source: "daemon", costBytes: priced, priced: { bytes: priced, peakBytes: 9.7 * GIB, runs: 2, command: COMMAND } });
    expect((await budget.snapshot()).reservedBytes).toBe(priced);
});

// (2026-12-26) Four test runs measured at 112 to 441 MiB waited four and a half minutes, each priced as a whole suite.
test("a command never measured is priced by its rule, one measured lighter by what it took", async () => {
    const budget = budgetOn(box(16, 4));
    const socketPath = await serve(budget, knownPeaks({ "cargo @shinobi-society: cargo build": 3 * GIB }));
    const unmeasured = await askRoom({ workload: "toolchain", waitSeconds: 0, socketPath, size: "targeted", signature: SIGNATURE });
    expect(unmeasured).toMatchObject({ verdict: "run", costBytes: 512 * MIB });
    expect(unmeasured.priced).toBeUndefined();
    const lighter = await askRoom({ workload: "toolchain", waitSeconds: 0, socketPath, size: "cargo-build", signature: { ...SIGNATURE, key: "cargo @shinobi-society: cargo build" } });
    expect(lighter).toMatchObject({ verdict: "run", costBytes: 3.5 * GIB, priced: { bytes: 3.5 * GIB, peakBytes: 3 * GIB } });
    expect((await budget.snapshot()).reservedBytes).toBe(4 * GIB);
});

test("a command never measured is priced by what its rule's others took, once enough of them are", async () => {
    const others = [0.6, 0.7, 0.8, 0.9, 1, 1.25, 3, 5].map((gib) => gib * GIB);
    const socketPath = await serve(budgetOn(box(16, 4)), knownPeaks({}, new Map(), others));
    const asked = await askRoom({ workload: "toolchain", waitSeconds: 0, socketPath, size: "targeted", signature: SIGNATURE });
    expect(asked).toMatchObject({ verdict: "run", costBytes: 1.25 * GIB });
    // A guess still, if a better one: never said to be what this command took, nor a reason not to start it.
    expect(asked.priced).toBeUndefined();
});

test("a peak past what the sandbox could hold prices the command at the sandbox's limit, where it waits like any large one", async () => {
    const socketPath = await serve(budgetOn(box(16, 4)), knownPeaks({ [KEY]: 15 * GIB }));
    const asked = await askRoom({ workload: "toolchain", waitSeconds: 0, socketPath, size: "targeted", signature: SIGNATURE });
    expect(asked).toMatchObject({ verdict: "wait", costBytes: 16 * GIB, needBytes: 17 * GIB });
});

// The stuck rule starts a command whose wait cannot help: one measured to need more than is free is known to be killed
// if it starts short, so it is held to its deadline, and starts only if room came; still short there, it is not started.
test("a command priced by its measured peak is not given up early on: it waits out its deadline for room", async () => {
    const peaks = knownPeaks({ [KEY]: 9.7 * GIB });
    const ask = (socketPath: string, waitSeconds: number) => askRoom({ workload: "toolchain", waitSeconds, socketPath, size: "targeted", signature: SIGNATURE });
    const short = await ask(await serve(roomAfter(box(18, 14), box(18, 2), 1_000), peaks), 120);
    expect(short).toMatchObject({ verdict: "refuse", source: "daemon", stuck: true, running: 0, decision: "hold" });
    expect(short.waitedMs).toBeGreaterThanOrEqual(120_000);
    await socket?.close();
    // Room past the moment a wait that cannot help is given up.
    const late = await ask(await serve(roomAfter(box(18, 14), box(18, 2), 60), peaks), 600);
    expect(late.verdict).toBe("run");
    expect(late.waitedMs).toBeGreaterThan(60_000);
});

test("a run the socket admitted is measured, and the next run of the same command is priced by its peak", async () => {
    const { proc, processes } = fakePeakProc();
    processes.set(500, { ppid: 400, start: 10, rssPages: 1_000, cmdline: queuedCmdline("cargo", "test", "-p", "integra-render", "--lib") });
    const records = fileCommandPeaks(dir);
    const watch = createPeakWatch({ record: records.record, proc, sampleMs: 0 });
    const budget = createResourceBudget({ read: async () => box(18, 4), sampleMs: 0, waitIntervalMs: 5, alive: () => true });
    const socketPath = await serve(budget, { ...watch, learned: records.learned });

    const first = await askRoom({ workload: "toolchain", waitSeconds: 0, socketPath, size: "targeted", pid: 500, signature: SIGNATURE });
    expect(first).toMatchObject({ verdict: "run", costBytes: 512 * MIB });
    // queue-run execs into cargo, whose test binary grows to 8.8 GiB, and the run ends.
    processes.set(500, { ppid: 400, start: 10, rssPages: 2_000, cmdline: "cargo\0test\0" });
    const binaryPages = Math.round((8.8 * GIB) / PAGE_BYTES);
    processes.set(501, { ppid: 500, start: 11, rssPages: binaryPages, cmdline: "integra_render-1f\0" });
    await watch.look();
    processes.delete(500);
    processes.delete(501);
    await watch.look();

    const peak = (2_000 + binaryPages) * PAGE_BYTES;
    const learned = Math.round(peak / MIB) * MIB;
    const next = await askRoom({ workload: "toolchain", waitSeconds: 0, socketPath, size: "targeted", pid: 600, signature: { ...SIGNATURE, start: 20 } });
    const priced = Math.ceil(Math.ceil(learned * 1.15) / MIB) * MIB;
    expect(next).toMatchObject({ verdict: "run", costBytes: priced, priced: { bytes: priced, peakBytes: learned, runs: 1, command: COMMAND } });
});

/* (2026-12-08, the shinobi-society sandbox: memory kills in 428 conversations, the daemon itself killed twice) ADMITTED
   INTO A CERTAIN KILL. "[memory-room] cargo: still short of memory after 120s (8.3 GiB free) — starting anyway" and
   "short of memory for 30s, and waiting longer would not help … — starting now", then the memory guard killed the test
   binary (13.5 GB resident, 3.8 GB swapped), rustc and cc1plus. Each case below started its command before. */

// A budget on a reading the test changes, a clock past a second at every look, and processes alive while listed.
const shinobi = (reading: () => MemoryReading) => {
    const live = new Set<number>();
    let at = 0;
    const budget = createResourceBudget({ read: async () => reading(), sampleMs: 0, waitIntervalMs: 1, now: () => (at += 1_100), alive: (pid) => live.has(pid) });
    return { budget, live };
};

test("a build is held while one admitted before it still runs, its reservation long absorbed, rather than started short beside it", async () => {
    let reading = box(18, 2);
    const { budget, live } = shinobi(() => reading);
    const socketPath = await serve(budget, knownPeaks({}));
    live.add(500);
    const first = await askRoom({ workload: "toolchain", waitSeconds: 0, socketPath, size: "cargo-build", pid: 500, signature: { ...SIGNATURE, key: "a", start: 1 } });
    expect(first.verdict).toBe("run");
    // The first build grows to 9 GiB: its reservation is all in the reading now, and 7 GiB is free for a second one's 8.
    reading = box(18, 11);
    live.add(600);
    const second = await askRoom({ workload: "toolchain", waitSeconds: 120, socketPath, size: "cargo-build", pid: 600, signature: { ...SIGNATURE, key: "b", start: 2 } });
    expect(second).toMatchObject({ verdict: "refuse", stuck: false, running: 1, decision: "hold" });
    expect(second.waitedMs).toBeGreaterThanOrEqual(120_000);
    // The first build ends: its memory comes back, and the second is let in on its next ask.
    live.delete(500);
    reading = box(18, 2);
    expect(await askRoom({ workload: "toolchain", waitSeconds: 60, socketPath, size: "cargo-build", pid: 600, signature: { ...SIGNATURE, key: "b", start: 2 } })).toMatchObject({
        verdict: "run",
    });
});

test("held to its ceiling beside running work, a build priced by its rule starts with what there is, and holds its price for it", async () => {
    let reading = box(18, 2);
    const { budget, live } = shinobi(() => reading);
    const socketPath = await serve(budget, knownPeaks({}));
    live.add(500);
    expect((await budget.admit({ workload: "toolchain", attended: false, where: "local", size: "cargo-build", pid: 500 })).verdict).toBe("run");
    reading = box(18, 11);
    live.add(600);
    const last = await askRoom({ workload: "toolchain", waitSeconds: 60, socketPath, size: "cargo-build", pid: 600, signature: { ...SIGNATURE, key: "b", start: 2 }, last: true });
    expect(last).toMatchObject({ verdict: "refuse", stuck: false, running: 1, decision: "start", freeBytes: 7 * GIB, costBytes: 7 * GIB });
    // Its price is held: nothing else is let into the room it starts into.
    expect((await budget.snapshot()).reservedBytes).toBe(7 * GIB);
    expect((await budget.admit({ workload: "toolchain", attended: false, where: "local" })).verdict).toBe("wait");
});

test("a command measured at 12.6 GiB is not started into 8.3 GiB free: not at its deadline, and not at its ceiling while others run", async () => {
    let reading = box(16, 7.7);
    const { budget, live } = shinobi(() => reading);
    const socketPath = await serve(budget, knownPeaks({ [KEY]: 12.6 * GIB }));
    live.add(700);
    const alone = await askRoom({ workload: "toolchain", waitSeconds: 120, socketPath, size: "targeted", pid: 700, signature: SIGNATURE });
    expect(alone).toMatchObject({ verdict: "refuse", stuck: true, running: 0, decision: "hold", priced: { peakBytes: 12.6 * GIB } });
    expect(alone.freeBytes).toBeCloseTo(8.3 * GIB, -6);
    // Beside a build still running, its reservation absorbed, it is held while that may end, and at its ceiling is still
    // not started.
    live.add(500);
    reading = box(16, 0.5);
    expect((await budget.admit({ workload: "toolchain", attended: false, where: "local", size: "cargo-build", pid: 500 })).verdict).toBe("run");
    reading = box(16, 7.7);
    const beside = await askRoom({ workload: "toolchain", waitSeconds: 120, socketPath, size: "targeted", pid: 700, signature: { ...SIGNATURE, start: 11 } });
    expect(beside).toMatchObject({ stuck: false, running: 1, decision: "hold" });
    const atCeiling = await askRoom({ workload: "toolchain", waitSeconds: 60, socketPath, size: "targeted", pid: 700, signature: { ...SIGNATURE, start: 11 }, last: true });
    expect(atCeiling).toMatchObject({ stuck: false, running: 1, decision: "stop" });
    expect(atCeiling.freeBytes).toBeCloseTo(8.3 * GIB, -6);
});

// (2026-12-26 19:24:17) Eight commands priced at 15.5 GiB started "anyway" at one look, each judged on that look's memory.
test("commands whose waits end short together do not all start into one room: the first holds its price, and the rest wait on it", async () => {
    const { budget, live } = shinobi(() => box(18, 16.5));
    const socketPath = await serve(budget, knownPeaks({}));
    const pids = Array.from({ length: 8 }, (_, index) => 601 + index);
    for (const pid of pids) {
        live.add(pid);
    }
    const answers = await Promise.all(pids.map((pid) => askRoom({ workload: "toolchain", waitSeconds: 600, socketPath, pid, signature: { ...SIGNATURE, key: `k${pid}`, start: pid } })));
    expect(answers.filter((answer) => answer.decision === "start")).toHaveLength(1);
    // The one started short is running admitted work, which the others now wait on.
    const held = answers.filter((answer) => answer.decision === "hold");
    expect(held).toHaveLength(7);
    for (const answer of held) {
        expect(answer).toMatchObject({ stuck: false, running: 1 });
    }
});

// (2026-12-26 19:44:02) Ten commands were promised 10 GiB while everything here had waited on memory 37% of the time.
test("nothing starts into a stall, however much is free: held while there is time, not started at its ceiling", async () => {
    const socketPath = await serve(shinobi(() => ({ ...box(42, 20), stallPercent: 37 })).budget, knownPeaks({}));
    const ask = (last: boolean) => askRoom({ workload: "toolchain", waitSeconds: 60, socketPath, size: "targeted", last });
    expect(await ask(false)).toMatchObject({ verdict: "refuse", stalled: true, decision: "hold" });
    expect(await ask(true)).toMatchObject({ verdict: "refuse", stalled: true, decision: "stop" });
});

test("work a command runs under is never what it waits on: it cannot end before the command does", async () => {
    let reading = box(18, 2);
    const { budget, live } = shinobi(() => reading);
    const parents = new Map<number, number[]>();
    const socketPath = await serve(budget, knownPeaks({}, parents));
    // A `pnpm -r typecheck` admitted and grown, whose `vue-tsc` queues for room again, two processes down.
    live.add(500);
    expect((await budget.admit({ workload: "toolchain", attended: false, where: "local", size: "cargo-build", pid: 500 })).verdict).toBe("run");
    live.add(600);
    reading = box(18, 10.5);
    parents.set(600, [550, 500, 400]);
    const nested = await askRoom({ workload: "toolchain", waitSeconds: 600, socketPath, size: "editor-typecheck", pid: 600, signature: { ...SIGNATURE, key: "v", start: 3 } });
    expect(nested).toMatchObject({ stuck: true, running: 0, decision: "start" });
    expect(nested.waitedMs).toBeLessThan(600_000);
});

// The whole path queue-run takes: `memory-room` over this socket, as the command queue-run runs before every heavy command.
const MEMORY_ROOM = fileURLToPath(import.meta.resolve("@intentic/constants/memory-room"));
const memoryRoom = (socketPath: string, args: readonly string[]): Promise<{ code: number | null; stderr: string }> =>
    new Promise((resolve) => {
        const child = spawn("node", [MEMORY_ROOM, "--class", "toolchain", "--label", "cargo-verify", ...args], { env: { ...process.env, INTENTIC_ROOM_SOCKET: socketPath } });
        let stderr = "";
        child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
        child.on("close", (code) => resolve({ code, stderr }));
    });

test("memory-room does not start the command the memory guard killed: it exits 75, and says how to make it fit", async () => {
    const { budget, live } = shinobi(() => box(16, 7.7));
    const socketPath = await serve(budget, knownPeaks({ [KEY]: 12.6 * GIB }));
    live.add(process.pid);
    const run = await memoryRoom(socketPath, ["--wait", "120", "--ceiling", "120", "--size", "targeted", "--pid", String(process.pid), "--key", KEY, "--command", COMMAND]);
    expect(run.code).toBe(75);
    expect(run.stderr).toContain("[memory-room] cargo-verify: not started: `cargo test --lib -p integra-render` peaked at 12.6 GiB over its last 2 runs");
    expect(run.stderr).toContain("only 8.3 GiB is free, and nothing admitted here is about to let more go");
    expect(run.stderr).toContain("`-j 2`, `-- --test-threads=2`");
});
