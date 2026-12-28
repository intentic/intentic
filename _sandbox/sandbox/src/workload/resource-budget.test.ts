import { askRoom, COST_BYTES, type MemoryReading } from "@intentic/constants/memory-room";
import { advanceTimersByTimeAsync, realYield } from "@intentic/testing/bun";
import { activityCell } from "../seams/gates/activity.js";
import { ON_TIME_LEASE_GRACE_MS } from "./leases/agent-leases.js";
import { HOST_HELD_MAX_AGE_MS, hostAwareReading, readMemoryReading } from "./readings/room-readings.js";
import { type Admission, type AdmitRequest, createResourceBudget, DISK_HOLD_MS, heldOff, type ResourceBudget, WORKLOAD_COST_BYTES } from "./resource-budget.js";

const GIB = 1024 ** 3;

// A box of `limitGib` with `residentGib` resident and `swapGib` swapped, as the formula reads it.
const box = (limitGib: number, residentGib: number, stallPercent = 0, swapGib = 0): MemoryReading => ({
    limitBytes: limitGib * GIB,
    usedBytes: (residentGib + swapGib) * GIB,
    swapBytes: swapGib * GIB,
    stallPercent,
    oomKills: undefined,
});

// A clock that moves a little more than a second at every look, so every look takes a fresh reading.
const ticking = (): (() => number) => {
    let at = 0;
    return () => (at += 1_100);
};

// The budget on a stated reading, changed by the test as it goes, on a clock that ticks or one the test moves.
const budgetOf = (reading: () => MemoryReading, now: () => number = ticking()): ResourceBudget =>
    createResourceBudget({ read: async () => reading(), now, sampleMs: 0, waitIntervalMs: 1, waitDeadlineMs: 20 });

const message = (admission: Admission): string => (admission.verdict === "run" ? "" : admission.message);

const person = (actor: string | undefined): AdmitRequest => ({ workload: "agentRuntime", attended: true, actor });
const background = (owner?: string): AdmitRequest => ({ workload: "agentRuntime", attended: false, owner });

test("a turn needs its runtime's cost free; work nobody waits on needs a person's turn on top", async () => {
    expect(WORKLOAD_COST_BYTES.agentRuntime).toBe(0.75 * GIB);
    expect((await budgetOf(() => box(10, 9.25)).admit(person("ada"))).verdict).toBe("run");
    expect((await budgetOf(() => box(10, 9.26)).admit(person("ada"))).verdict).toBe("refuse");
    expect((await budgetOf(() => box(10, 8.25)).admit(background())).verdict).toBe("run");
    expect((await budgetOf(() => box(10, 8.26)).admit(background())).verdict).toBe("wait");
});

// The reading rides the refusal so the composer's notice can offer a raise sized against this box.
test("a refusal on a paging box names the swap and carries the reading it was decided on", async () => {
    const refused = await budgetOf(() => box(16, 15.5, 0, 7)).admit(person("ada"));
    expect(refused).toEqual({
        verdict: "refuse",
        message:
            "Sandbox memory is low: 15.5 GiB resident + 7.0 GiB swapped, against 16.0 GiB. Starting another agent now can slow the running ones down, and if memory runs out, the system kills processes to free it.",
        memory: { limitBytes: 16 * GIB, residentBytes: 15.5 * GIB, swapBytes: 7 * GIB },
        waitedMs: 0,
    });
});

// The limit bounds resident pages; cold pages parked in swap leave that room free. Paging back in shows as a stall.
test("swap that sits idle takes no room from new work; a box paging it back in is held by its stall", async () => {
    expect((await budgetOf(() => box(16, 10, 0, 8)).admit({ workload: "toolchain", attended: false })).verdict).toBe("run");
    expect((await budgetOf(() => box(16, 10, 40, 8)).admit({ workload: "toolchain", attended: false })).verdict).toBe("wait");
});

// Swap with no room left parks nothing more: a page touched comes back only by pushing another out, so it all counts.
test("swap that has filled its limit counts against the limit with the resident pages", async () => {
    const full = (): MemoryReading => ({ ...box(20, 12, 0, 10), swapLimitBytes: 10 * GIB });
    expect(await budgetOf(full).admit(person("ada"))).toMatchObject({
        verdict: "refuse",
        memory: { limitBytes: 20 * GIB, residentBytes: 12 * GIB, swapBytes: 10 * GIB },
    });
    expect((await budgetOf(full).snapshot()).freeBytes).toBe(0);
});

test("a reservation that names its process is handed back the moment that process exits", async () => {
    const running = new Set([4242]);
    let now = 0;
    const budget = createResourceBudget({ read: async () => box(16, 13.5), now: () => now, alive: (pid) => running.has(pid), sampleMs: 0 });
    expect((await budget.admit({ workload: "toolchain", attended: false, pid: 4242 })).verdict).toBe("run");
    now = 2_000;
    expect((await budget.snapshot()).reservedBytes).toBe(GIB);
    expect((await budget.admit({ workload: "toolchain", attended: false })).verdict).toBe("wait");
    running.delete(4242);
    now = 4_000;
    expect((await budget.snapshot()).reservedBytes).toBe(0);
    expect((await budget.admit({ workload: "toolchain", attended: false })).verdict).toBe("run");
});

test("a pid this daemon cannot see keeps the timed hold rather than reading as exited", async () => {
    let now = 0;
    const budget = createResourceBudget({ read: async () => box(16, 4), now: () => now, alive: () => false, sampleMs: 0 });
    await budget.admit({ workload: "toolchain", attended: false, pid: 4242 });
    now = 2_000;
    expect((await budget.snapshot()).reservedBytes).toBe(GIB);
});

test("a stalled box is short whatever its byte count, and a stall refusal carries no reading to raise", async () => {
    const stalled = await budgetOf(() => box(10, 3, 87)).admit(person("ada"));
    expect(stalled).toEqual({ verdict: "refuse", message: expect.stringContaining("for 87% of the last ten seconds"), waitedMs: 0 });
    expect((await budgetOf(() => box(10, 3, 19.9)).admit(person("ada"))).verdict).toBe("run");
});

// (2026-11-05) The daemon's own read of the files, a 16 GiB sandbox as the entrypoint bounds it: memory.high 14.4 GiB, the
// workload leaf walled at 12.5 GiB with 4 GiB of swap, 12 GiB in use of which the daemon's leaf holds 1.25. The container
// alone leaves 2.4 GiB, which fits a background build's 1 GiB and a person's turn; the leaf, where that build would run,
// has 1.75.
test("the daemon reads the workload leaf's wall, and holds a build the leaf has no room for", async () => {
    const CG = "/sys/fs/cgroup";
    const container = {
        "/proc/meminfo": "MemTotal: 33554432 kB\nMemAvailable: 20971520 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n",
        [`${CG}/memory.high`]: `${Math.floor((16 * GIB) / 100) * 90}\n`,
        [`${CG}/memory.max`]: `${16 * GIB}\n`,
        [`${CG}/memory.current`]: `${12 * GIB}\n`,
    };
    const bounded = { ...container, [`${CG}/workload/memory.current`]: `${10.75 * GIB}\n`, [`${CG}/workload/memory.max`]: `${12.5 * GIB}\n` };
    const filesOf =
        (texts: Readonly<Record<string, string>>) =>
        async (path: string): Promise<string | undefined> =>
            texts[path];
    const budgetOver = (texts: Readonly<Record<string, string>>): ResourceBudget => createResourceBudget({ read: () => readMemoryReading(filesOf(texts)), sampleMs: 0 });
    const build: AdmitRequest = { workload: "toolchain", attended: false };

    expect((await readMemoryReading(filesOf(bounded))).limitBytes).toBe(13.75 * GIB);
    expect((await budgetOver(bounded).snapshot()).freeBytes).toBe(1.75 * GIB);
    expect((await budgetOver(bounded).admit(build)).verdict).toBe("wait");
    expect((await budgetOver(bounded).admit(person("ada"))).verdict).toBe("run");
    // A leaf with no wall, or none at all, is the container's reading as before, and the build fits.
    const unbounded = { ...bounded, [`${CG}/workload/memory.max`]: "max\n" };
    expect(await readMemoryReading(filesOf(unbounded))).toEqual(await readMemoryReading(filesOf(container)));
    expect((await budgetOver(unbounded).admit(build)).verdict).toBe("run");
    expect((await budgetOver(container).admit(build)).verdict).toBe("run");
});

test("a sandbox nothing measures has no opinion, and runs", async () => {
    const unknown: MemoryReading = { limitBytes: undefined, usedBytes: undefined, swapBytes: 0, stallPercent: 95, oomKills: undefined };
    expect(await budgetOf(() => unknown).admit(background())).toEqual({ verdict: "run", waitedMs: 0 });
});

// The hard stop this replaced: the same message refused press after press until the box happened to recover.
test("a person is held once a spell on a short box, each for themselves; a reading with room for one ends the spell", async () => {
    let reading = box(10, 9.5);
    let now = 0;
    const budget = budgetOf(
        () => reading,
        () => now,
    );
    const verdicts = async (...actors: (string | undefined)[]): Promise<string[]> => {
        const answered: string[] = [];
        for (const actor of actors) {
            answered.push((await budget.admit(person(actor))).verdict);
        }
        return answered;
    };
    // A caller the daemon could not name is one person too.
    expect(await verdicts("ada", "ada", "grace", undefined, undefined)).toEqual(["refuse", "run", "refuse", "refuse", "run"]);
    reading = box(10, 4);
    now = 100_000;
    expect(await verdicts("ada")).toEqual(["run"]);
    reading = box(10, 9.5);
    now = 300_000;
    expect(await verdicts("ada")).toEqual(["refuse"]);
});

test("work nobody waits on is answered `wait` when it asks no wait, and never warns anybody", async () => {
    const budget = budgetOf(() => box(10, 9.5));
    expect(await budget.admit(background())).toEqual({ verdict: "wait", message: "Sandbox memory is low: 9.5 GiB of 10.0 GiB used", waitedMs: 0 });
    // A person going ahead does not wave background work through behind them.
    await budget.admit(person("ada"));
    await budget.admit(person("ada"));
    expect((await budget.admit(background())).verdict).toBe("wait");
});

// A burst of spawns lands before any of them shows in the cgroup, so without the ledger every one passes the same reading.
test("a burst of background work on one reading admits only as many as the room holds, and says what is held", async () => {
    const budget = budgetOf(() => box(16, 13));
    expect(await Promise.all(["a", "b"].map(async (id) => (await budget.admit(background(id))).verdict))).toEqual(["run", "run"]);
    expect(await budget.admit(background("c"))).toEqual({
        verdict: "wait",
        message: "Sandbox memory is low: 13.0 GiB of 16.0 GiB used, and 1.5 GiB held for work that just started",
        waitedMs: 0,
    });
    expect((await budget.snapshot()).reservedBytes).toBe(1.5 * GIB);
});

test("an owner's own reservation never counts against it, and a reservation ages out after ninety seconds", async () => {
    let now = 0;
    const budget = budgetOf(
        () => box(16, 13),
        () => now,
    );
    expect((await budget.admit(background("a"))).verdict).toBe("run");
    expect((await budget.admit(background("a"))).verdict).toBe("run");
    now = 89_999;
    expect((await budget.admit(background("b"))).verdict).toBe("wait");
    now = 90_000;
    expect((await budget.admit(background("b"))).verdict).toBe("run");
});

test("work sent to a runner holds nothing here and is never held for this sandbox's room", async () => {
    const budget = budgetOf(() => box(10, 9.9));
    expect(await budget.admit({ ...background("child"), where: { runner: "rig" } })).toEqual({ verdict: "run", waitedMs: 0 });
    expect((await budget.snapshot()).reservedBytes).toBe(0);
    expect((await budget.admit(person("ada"))).verdict).toBe("refuse");
});

test("held work is told once what is short, and starts the moment the room is there", async () => {
    const readings = [box(10, 9.5), box(10, 9.5), box(10, 4)];
    let now = 0;
    const budget = createResourceBudget({ read: async () => readings.shift() ?? box(10, 4), now: () => (now += 2_000), sampleMs: 0, waitIntervalMs: 1 });
    const told: string[] = [];
    const admitted = await budget.admit({ ...background("a"), wait: { onShort: (diagnosis) => told.push(diagnosis) } });
    expect(admitted.verdict).toBe("run");
    // Two short readings looked at, then the one with room: it started on the first look that had room.
    expect(readings).toEqual([]);
    expect(told).toEqual(["Sandbox memory is low: 9.5 GiB of 10.0 GiB used"]);
});

test("held work that waits out its deadline is turned away with what was still short, and says it did not start", async () => {
    const turnedAway = await budgetOf(() => box(10, 9.9)).admit({ ...background("a"), wait: {} });
    expect(turnedAway.verdict).toBe("refuse");
    expect(message(turnedAway)).toBe(
        "Sandbox memory is low: 9.9 GiB of 10.0 GiB used. This background work waited 1 minute for room and did not start: work people send gets the room first.",
    );
});

// 2026-11-17, the shinobi-society audit: a cargo build's reservation was held whole for ninety seconds while the build
// already showed in the reading, so a second build within them needed ~15 GiB free rather than 8.
test("a reservation stops holding what its work already shows in the reading, and a reading that fell shrinks nothing", async () => {
    let reading = box(18, 1);
    const budget = budgetOf(() => reading);
    const cargo = (owner: string): AdmitRequest => ({ workload: "toolchain", attended: false, owner, size: "cargo-build" });
    expect((await budget.admit(cargo("a"))).verdict).toBe("run");
    expect((await budget.snapshot()).reservedBytes).toBe(7 * GIB);
    reading = box(18, 5);
    expect((await budget.snapshot()).reservedBytes).toBe(3 * GIB);
    reading = box(18, 0.5);
    expect((await budget.snapshot()).reservedBytes).toBe(7 * GIB);
    reading = box(18, 9);
    expect((await budget.snapshot()).reservedBytes).toBe(0);
    // 9 GiB free and nothing held: a second build's 7 GiB and a person's 1 fit.
    expect((await budget.admit(cargo("b"))).verdict).toBe("run");
    expect((await budget.admit(cargo("c"))).verdict).toBe("wait");
});

// 2026-12-08, the shinobi-society sandbox: a second build admitted after the first had grown by 9 GiB was held at 5 GiB,
// the first's growth taken off it too, and other work was let into the room it was about to take.
test.each([
    ["nothing held", [], 10, 0],
    ["a reading that counts nothing", [[7, 2]], undefined, 7],
    ["two admitted before the growth", [[7, 2], [7, 6]], 10, 6],
    ["one no reading measured beside one grown into it", [[1, undefined], [7, 2]], 20, 1],
    ["one admitted after another had grown", [[7, 2], [7, 11]], 11, 7],
    ["both growing since", [[7, 2], [7, 11]], 15, 3],
    ["both in the reading", [[7, 2], [7, 11]], 25, 0],
] as const)("what reservations still hold off a reading, by its growth since each: %s", (_case, held, counted, holds) => {
    const bytes = (gib: number | undefined): number | undefined => (gib === undefined ? undefined : gib * GIB);
    expect(heldOff(held.map(([size, at]) => ({ bytes: size * GIB, countedAt: bytes(at) })), bytes(counted))).toBe(holds * GIB);
});

test("held work asked to give up once waiting cannot help ends early where its price fits and says so; any other waits out its deadline, and says so too", async () => {
    const asked = (usedGib: number, giveUpWhenStuck: boolean) =>
        createResourceBudget({ read: async () => box(10, usedGib), now: ticking(), sampleMs: 0, waitIntervalMs: 1 }).admit({
            ...background("a"),
            wait: { deadlineMs: 600_000, giveUpWhenStuck },
        });
    // 1.5 GiB free: its 0.75 fits, and only a person's turn beside it does not.
    const gaveUp = await asked(8.5, true);
    expect(gaveUp).toMatchObject({ verdict: "refuse", stuck: true, diagnosis: "Sandbox memory is low: 8.5 GiB of 10.0 GiB used" });
    expect(gaveUp.waitedMs).toBeGreaterThanOrEqual(30_000);
    expect(gaveUp.waitedMs).toBeLessThan(60_000);
    for (const waited of [await asked(8.5, false), await asked(9.9, true)]) {
        expect(waited).toMatchObject({ verdict: "refuse", stuck: true });
        expect(waited.waitedMs).toBeGreaterThanOrEqual(600_000);
    }
});

test("a reused PID releases the original command's memory promise", async () => {
    let start = 10;
    const budget = createResourceBudget({ read: async () => box(16, 4), alive: (pid, ticks) => pid === 501 && ticks === start, sampleMs: 0 });
    expect((await budget.admit({ workload: "toolchain", attended: false, pid: 501, startTicks: start })).verdict).toBe("run");
    expect((await budget.snapshot()).reservedBytes).toBe(GIB);
    start++;
    expect((await budget.snapshot()).reservedBytes).toBe(0);
});

/* (2026-12-26 19:19) Seven `lsp diag` runs were admitted to a pool that runs two: five held a quarter of the room for
   ninety seconds that nothing used, and then ran with nothing held. */
test("work behind its pool's width holds nothing until a slot is free for it, and its price from then", async () => {
    let now = 0;
    const alive = new Set([501, 502, 503]);
    const budget = createResourceBudget({ read: async () => box(16, 4), now: () => now, alive: (pid) => alive.has(pid), sampleMs: 0 });
    for (const pid of alive) {
        expect((await budget.admit({ workload: "toolchain", attended: false, pid, lane: { pool: "lsp-diag", limit: 2 } })).verdict).toBe("run");
    }
    const reserved = async (at: number): Promise<number> => {
        now = at;
        return (await budget.snapshot()).reservedBytes / GIB;
    };
    expect(await reserved(2_000)).toBe(2);
    // The first two have aged out of the ledger; the third still waits for a slot.
    expect(await reserved(100_000)).toBe(0);
    alive.delete(501);
    expect(await reserved(102_000)).toBe(1);
    expect(await reserved(192_000)).toBe(0);
});

/* (2026-12-26 19:31 to 19:47) Another sandbox in the same VM took 19 GiB in sixteen minutes while this one used half of
   its limit, and each look here admitted work on memory that was gone before the work had grown. */
test("work nobody waits on is kept out of what others on the machine are taking; a person's is judged on what there is", async () => {
    let at = 0;
    let availableGib = 12;
    const budget = budgetOf(() => ({ ...box(42, 20), availableBytes: availableGib * GIB }), () => at);
    const build: AdmitRequest = { workload: "toolchain", attended: false };
    await budget.snapshot();
    availableGib = 4.5;
    at = 60_000;
    expect(await budget.admit(build)).toMatchObject({
        verdict: "wait",
        message: "Sandbox memory is low: the machine it runs on has 4.5 GiB available, 4.0 GiB of it kept for other work there, which took that much in the last two minutes",
    });
    expect((await budget.admit(person("ada"))).verdict).toBe("run");
    // Two minutes on, nobody has taken more.
    for (at = 70_000; at <= 190_000; at += 10_000) {
        await budget.snapshot();
    }
    expect((await budget.admit(build)).verdict).toBe("run");
});

// (2026-12-25) The disk stayed saturated for up to 26 minutes of an overnight fan-out, with 16.8 GiB free, and held agent
// turns for 48 of them: it holds a request for DISK_HOLD_MS over all its asks, then memory alone does. (2026-12-26) Only
// work that moves much of the disk: a cargo build, an install.
test("a saturated disk holds work that moves much of it for a minute and a half over every ask, and short memory for as long as it is short", async () => {
    let at = 0;
    let used = 4;
    const budget = budgetOf(() => ({ ...box(16, used), ioStallPercent: 80, ioStallSustainedPercent: 60 }), () => at);
    const install = (owner: string): AdmitRequest => ({ workload: "install", attended: false, owner });
    const build: AdmitRequest = { workload: "toolchain", attended: false, pid: process.pid, movesDisk: true };
    expect(message(await budget.admit(install("deps")))).toContain("The sandbox's disk is saturated");
    expect((await budget.admit(build)).verdict).toBe("wait");
    // An agent turn, a scoped test and a type check barely touch it.
    expect((await budget.admit(background("sub-pond"))).verdict).toBe("run");
    expect((await budget.admit({ workload: "toolchain", attended: false, size: "targeted" })).verdict).toBe("run");
    at = DISK_HOLD_MS - 1;
    expect((await budget.admit(install("deps"))).verdict).toBe("wait");
    at = DISK_HOLD_MS + 1_000;
    // One asked for only now starts a wait of its own.
    expect((await budget.admit(install("late"))).verdict).toBe("wait");
    used = 15.5;
    at += 2_000;
    expect(message(await budget.admit(install("deps")))).toContain("Sandbox memory is low");
    used = 4;
    at += 2_000;
    expect((await budget.admit(install("deps"))).verdict).toBe("run");
    expect((await budget.admit(build)).verdict).toBe("run");
    // Admitted once, its next run is a new request.
    expect((await budget.admit(install("deps"))).verdict).toBe("wait");
});

// (2026-11-02) rog: the sandbox's VM had room while Windows under it had 1.1 GB left.
test("heavy work waits for the machine the sandbox runs on while it is short, and a host that cannot say holds nothing", async () => {
    const rog = { name: "rog", availableBytes: 1.1 * GIB, totalBytes: 32 * GIB, reserveBytes: 3.2 * GIB };
    let host: typeof rog | undefined = rog;
    const reading = hostAwareReading(async () => box(16, 4));
    const budget = createResourceBudget({ read: reading.read, now: ticking(), sampleMs: 0, waitIntervalMs: 1, waitDeadlineMs: 20 });
    // Before boot hands a source over, the sandbox's own reading is all there is; what it admits counts against the host.
    expect((await budget.admit({ workload: "toolchain", attended: false })).verdict).toBe("run");
    reading.answerToHost(async () => host);
    const held = await budget.admit({ workload: "toolchain", attended: false, wait: {} });
    expect(held.verdict).toBe("refuse");
    expect(message(held)).toBe(
        "rog, the machine this sandbox runs on, is low on memory: it has 1.1 GiB available of 32.0 GiB, 1.0 GiB of it held for work that just started, and heavy work waits while starting it would leave it under 2.5 GiB. This background work waited 1 minute for room and did not start: work people send gets the room first.",
    );
    // A person's turn is never held for the host, and a death in here is never put down to it.
    expect((await budget.admit(person("ada"))).verdict).toBe("run");
    expect(await budget.shortRecently()).toBe(false);
    // No fresh reading from the host, or one that fails, is no constraint.
    host = undefined;
    expect((await budget.admit({ workload: "toolchain", attended: false })).verdict).toBe("run");
    reading.answerToHost(async () => {
        throw new Error("hub gone");
    });
    expect((await budget.admit({ workload: "toolchain", attended: false })).verdict).toBe("run");
});

// (2026-12-21) rog: the host part of a reading is its agent's last heartbeat, up to 30 s old, and heavy commands held on
// it were let go on the next heartbeat's beat, whatever Windows had in between. The stub answers a plain read with that
// heartbeat and a read that names an age with what the machine has now.
const heartbeatAnd = (heartbeatGib: number, nowGib: () => number) => {
    const asks: (number | undefined)[] = [];
    const reading = hostAwareReading(async () => box(40, 16));
    reading.answerToHost(async (options) => {
        asks.push(options?.maxAgeMs);
        return { name: "rog", availableBytes: (options?.maxAgeMs === undefined ? heartbeatGib : nowGib()) * GIB, totalBytes: 64 * GIB, reserveBytes: 6.4 * GIB };
    });
    const budget = createResourceBudget({ read: reading.read, now: ticking(), sampleMs: 0, waitIntervalMs: 1, waitDeadlineMs: 600_000 });
    return { asks, budget };
};
const heavy: AdmitRequest = { workload: "toolchain", attended: false, size: "editor-typecheck" };

test("work the host's last heartbeat would hold is judged on what the host says now, and starts where that has room", async () => {
    const { asks, budget } = heartbeatAnd(7, () => 18);
    let short: string | undefined;
    // 7 GiB less the editor's 7 GiB typecheck leaves the machine nothing; 18 GiB leaves it the 2.5 GiB it needs, and the command never waits or hears of it.
    const admitted = await budget.admit({ ...heavy, wait: { onShort: (diagnosis) => (short = diagnosis) } });
    expect(admitted).toEqual({ verdict: "run", waitedMs: 0 });
    expect(short).toBeUndefined();
    expect(asks).toEqual([undefined, HOST_HELD_MAX_AGE_MS]);
    // The same for work that would be answered `wait` rather than held.
    expect((await heartbeatAnd(7, () => 18).budget.admit(heavy)).verdict).toBe("run");
    // A host short by its own word still holds it, named by that word.
    const stillShort = await heartbeatAnd(7, () => 8).budget.admit(heavy);
    expect(stillShort).toMatchObject({ verdict: "wait", message: expect.stringContaining("it has 8.0 GiB available of 64.0 GiB") });
});

test("work held for the host reads what the host says now at every look, and starts on the first that has room", async () => {
    let looks = 0;
    // Short for the first three asks, then Windows has its memory back: no heartbeat came in between.
    const { asks, budget } = heartbeatAnd(7, () => ((looks += 1) > 3 ? 18 : 8));
    const admitted = await budget.admit({ ...heavy, wait: {} });
    expect(admitted.verdict).toBe("run");
    expect(admitted.waitedMs).toBeGreaterThan(0);
    expect(looks).toBe(4);
    // Every reading taken while it was held asked the machine; only the first, before anything was held, did not.
    expect(asks).toEqual([undefined, ...Array.from({ length: 4 }, () => HOST_HELD_MAX_AGE_MS)]);
});

test("work the host has room for, a person's turn, and work short of the sandbox's own room never have the machine asked", async () => {
    const roomy = heartbeatAnd(18, () => 18);
    expect((await roomy.budget.admit(heavy)).verdict).toBe("run");
    expect((await roomy.budget.admit(person("ada"))).verdict).toBe("run");
    // 30 GiB fits a host with 40 GiB available, and not the 24 GiB the sandbox has free.
    const full = heartbeatAnd(40, () => 40);
    expect(await full.budget.admit({ ...heavy, size: "30720m" })).toMatchObject({ verdict: "wait", message: "Sandbox memory is low: 16.0 GiB of 40.0 GiB used" });
    const tight = heartbeatAnd(7, () => 7);
    expect((await tight.budget.admit(person("ada"))).verdict).toBe("run");
    expect([...roomy.asks, ...full.asks, ...tight.asks]).toEqual([undefined, undefined, undefined, undefined]);
});

// (2026-11-19) The shinobi-society subagents sat "Waiting for memory" for hours with 2.5 to 3.7 GiB free on a 32 GB laptop
// whose reserve line was 3.2 GiB, which no waiting in the sandbox could change: an agent turn answers to the host only down
// to its 1.5 GiB floor, after its own cost and what started just before it, while heavy work leaves it 1 GiB more.
test("an agent turn nobody waits on starts while the host keeps its floor; heavy work still waits", async () => {
    const laptop = (availableGib: number) => ({ name: "rog", availableBytes: availableGib * GIB, totalBytes: 32 * GIB, reserveBytes: 3.2 * GIB });
    const on = (availableGib: number, sandbox: MemoryReading = box(16, 4)): ResourceBudget => {
        const reading = hostAwareReading(async () => sandbox);
        reading.answerToHost(async () => laptop(availableGib));
        return createResourceBudget({ read: reading.read, now: ticking(), sampleMs: 0, waitIntervalMs: 1, waitDeadlineMs: 20 });
    };
    const budget = on(2.8);
    expect((await budget.admit({ workload: "toolchain", attended: false })).verdict).toBe("wait");
    expect((await budget.admit(background("child-1"))).verdict).toBe("run");
    // What the first one took counts against the host until the reading shows it: a second would leave it under its floor.
    expect(await budget.admit(background("child-2"))).toMatchObject({
        verdict: "wait",
        message: "rog, the machine this sandbox runs on, is low on memory: it has 2.8 GiB available of 32.0 GiB, 0.8 GiB of it held for work that just started, and heavy work waits while starting it would leave it under 1.5 GiB",
    });
    // Under its floor, and a sandbox short of its own room, still hold it.
    expect((await on(2).admit(background("child"))).verdict).toBe("wait");
    expect((await on(8, box(16, 14.5)).admit(background("child"))).verdict).toBe("wait");
});

// (2026-11-30, ADEMark C1) The 7 GiB sandbox as memory-room.test.ts reads it off its own files: the workload leaf's 5.25
// GiB wall and the daemon's 0.75 GiB beside it make a 6 GiB limit, 1.625 GiB of it used (the daemon, a lead agent's
// runtime, the extension host and the gateways). The lead's turn holds a lease on what an agent turn may grow to, the
// price until agents here are measured, less the 0.375 GiB its runtime already holds. At 1 GiB per turn beside a 1 GiB
// person reserve, the fourth child of the lead's four-way fan-out waited for a sibling to end.
describe("a lead's fan-out in a 7 GiB sandbox", () => {
    const sevenGib = (): MemoryReading => box(6, 1.625);
    const leadLeased = (): ResourceBudget =>
        createResourceBudget({
            read: async () => sevenGib(),
            now: ticking(),
            sampleMs: 0,
            waitIntervalMs: 1,
            waitDeadlineMs: 20,
            leases: () => ({ envelopeBytes: COST_BYTES.agentRuntime, learnedFrom: 0, agents: new Map([["lead", 0.375 * GIB]]) }),
        });
    // A child as child-room.ts asks for it: a turn nobody waits on, admitted for its door, in its parent's group.
    const child = (id: string, reserve: boolean): AdmitRequest => ({ ...background(id), reserve, forTurn: true, group: "lead", wait: {} });
    // How many children one after another start before one is held.
    const fitting = async (budget: ResourceBudget, reserve: boolean): Promise<number> => {
        for (let started = 0; ; started += 1) {
            if ((await budget.admit(child(`child-${String(started + 1)}`, reserve))).verdict !== "run") {
                return started;
            }
        }
    };

    // 4.375 GiB free, less the lead's 0.375 GiB lease: five turns of 0.75 GiB fit, or four beside a person's turn.
    test("four children start together, and those of a lead nobody watches leave a person's turn free beside them", async () => {
        expect(await fitting(leadLeased(), false)).toBe(5);
        expect(await fitting(leadLeased(), true)).toBe(4);
    });

    // 2026-12-01, ADEMark C1: a lead's four children were refused as their turns began, and its four retries waited for
    // memory "held for work that just started" for the ninety seconds the refused ones' reservations stood.
    test("four children refused before their turns ran hand their room back, and four retries start at once", async () => {
        const budget = leadLeased();
        for (const id of ["refused-1", "refused-2", "refused-3", "refused-4"]) {
            expect(await budget.admit(child(id, true))).toEqual({ verdict: "run", waitedMs: 0 });
        }
        // Held, they leave no room for a fifth.
        expect((await budget.admit(child("retry-0", true))).verdict).toBe("refuse");
        for (const id of ["refused-1", "refused-2", "refused-3", "refused-4"]) {
            budget.release(id);
        }
        expect((await budget.snapshot()).reservedBytes).toBe(0);
        const retries = [];
        for (const id of ["retry-1", "retry-2", "retry-3", "retry-4"]) {
            retries.push(await budget.admit(child(id, true)));
        }
        expect(retries).toEqual(Array.from({ length: 4 }, () => ({ verdict: "run", waitedMs: 0 })));
    });

    test("a release hands back only that owner's turn, and nothing of another's or of other work", async () => {
        const budget = leadLeased();
        expect((await budget.admit({ workload: "toolchain", attended: false, owner: "child-1" })).verdict).toBe("run");
        expect((await budget.admit(child("child-1", true))).verdict).toBe("run");
        expect((await budget.admit(child("child-2", true))).verdict).toBe("run");
        budget.release("child-1");
        // child-2's turn and child-1's build are still held: 0.75 GiB and 1 GiB.
        expect((await budget.snapshot()).reservedBytes).toBe(1.75 * GIB);
    });
});

// (2026-12-15, x-grow) An 18 GiB sandbox using 5.5 GiB, six agent turns running whose 2.1 GiB envelopes, less the 0.17
// GiB each holds, kept 11.6 GiB: an automation's fire waited the door's ten minutes on them and never started. They keep
// 5.1 since 2026-12-26, so the same wait takes a sandbox using 10.5.
describe("a turn due at a moment, beside six leased agent turns", () => {
    const sixRunning = new Map(["a", "b", "c", "d", "e", "f"].map((id) => [id, 0.17 * GIB] as const));
    const leased = (reading: () => MemoryReading, now: () => number): ResourceBudget =>
        createResourceBudget({ read: async () => reading(), now, sampleMs: 0, waitIntervalMs: 1, waitDeadlineMs: 20, leases: () => ({ envelopeBytes: 2.1 * GIB, learnedFrom: 50, agents: sixRunning }) });
    const fire = (dueAt?: number): AdmitRequest => ({ ...background("a-x-grow-1"), dueAt });

    test("waits on the other turns' leases for its grace, then on the room memory measures alone; one due at no moment waits on both", async () => {
        let at = 1_000;
        let reading = box(18, 10.5);
        const budget = leased(() => reading, () => at);
        expect(await budget.admit(fire(0))).toMatchObject({ verdict: "wait", message: expect.stringContaining("Sandbox memory is spoken for: 6 agent turns") });
        at = ON_TIME_LEASE_GRACE_MS;
        expect((await budget.admit(fire())).verdict).toBe("wait");
        reading = box(18, 15.5);
        at += 2_000;
        expect((await budget.admit(fire(0))).verdict).toBe("wait");
        reading = box(18, 10.5);
        at += 2_000;
        expect(await budget.admit(fire(0))).toEqual({ verdict: "run", waitedMs: 0 });
        // Admitted, it holds its envelope for the work after it.
        expect((await budget.snapshot()).reservedBytes).toBe(2.1 * GIB);
    });
});

test("an abort ends a wait without its deadline, and holds nothing", async () => {
    const controller = new AbortController();
    let reading = box(10, 9.9);
    const budget = createResourceBudget({ read: async () => reading, now: ticking(), sampleMs: 0, waitIntervalMs: 60_000, waitDeadlineMs: 600_000 });
    const held = budget.admit({ ...background("a"), wait: { signal: controller.signal, startsShort: () => true } });
    await realYield();
    reading = box(10, 2);
    controller.abort();
    expect((await held).verdict).toBe("refuse");
    // Whoever asked is gone: neither the room there is now nor a short start is held for it.
    expect((await budget.snapshot()).reservedBytes).toBe(0);
});

// A child admitted while it waited as `pending` is admitted: the door that plans its turn must not judge it again on a
// fresh reading and turn it away after all.
test("work admitted for a turn is not judged a second time at the door, and only once", async () => {
    let reading = box(16, 13);
    const budget = budgetOf(() => reading);
    expect((await budget.admit({ ...background("child"), forTurn: true, wait: {} })).verdict).toBe("run");
    // The box fills between the child's admission and its door; a fresh judgement would hold it.
    reading = box(16, 15.5);
    expect(await budget.admit(background("child"))).toEqual({ verdict: "run", waitedMs: 0 });
    // The kept admission is taken once: a second turn of the same child is judged like anything else.
    expect((await budget.admit(background("child"))).verdict).toBe("wait");
});

// Asked before a turn's workspace is set up and again as it is planned, a minute later on a loaded machine: a child's
// admission reaches the second door too, and what it holds is whole and lasts from the door that took it.
test("a kept admission a door keeps for the next is still kept there, and is held whole from the last that took it", async () => {
    let reading = box(16, 8);
    let now = 0;
    const budget = budgetOf(
        () => reading,
        () => now,
    );
    const held = async (): Promise<number> => (await budget.snapshot(0)).reservedBytes;
    expect((await budget.admit({ ...background("child"), forTurn: true, wait: {} })).verdict).toBe("run");
    // Something else grew by all it holds while the child was being set up.
    reading = box(16, 15.5);
    now = 60_000;
    expect(await held()).toBe(0);
    expect((await budget.admit({ ...background("child"), forTurn: true })).verdict).toBe("run");
    expect(await held()).toBe(WORKLOAD_COST_BYTES.agentRuntime);

    now = 120_000;
    expect((await budget.admit(background("child"))).verdict).toBe("run");
    now = 200_000;
    expect(await held()).toBe(WORKLOAD_COST_BYTES.agentRuntime);
    now = 211_000;
    expect(await held()).toBe(0);
});

test("two children waiting on one reading: the first takes the room and the second keeps waiting", async () => {
    const budget = budgetOf(() => box(16, 13.75));
    const [first, second] = await Promise.all([budget.admit({ ...background("a"), wait: {} }), budget.admit({ ...background("b"), wait: {} })]);
    expect(first).toEqual({ verdict: "run", waitedMs: 0 });
    expect(second.verdict).toBe("refuse");
});

test("a death certificate reads what the sampler saw in the last few minutes, not a verdict taken now", async () => {
    let reading = box(10, 9.9);
    let now = 0;
    const budget = budgetOf(
        () => reading,
        () => now,
    );
    await budget.snapshot();
    reading = box(10, 2);
    now = 60_000;
    expect(await budget.shortRecently()).toBe(true);
    now = 400_000;
    expect(await budget.shortRecently()).toBe(false);
});

// What a hold waiting for room reads: memory calming down is room on every reading since, not one good sample.
test("room for a person's turn is dated from the first of an unbroken run of readings that had it", async () => {
    let reading = box(10, 9.5);
    let now = 0;
    const budget = budgetOf(
        () => reading,
        () => now,
    );
    expect(await budget.roomSince()).toBeUndefined();
    reading = box(10, 4);
    now = 10_000;
    expect(await budget.roomSince()).toBe(10_000);
    now = 20_000;
    expect(await budget.roomSince()).toBe(10_000);
    // One short reading between breaks the run: the room counts again from the reading after it.
    reading = box(10, 9.5);
    now = 30_000;
    expect(await budget.roomSince()).toBeUndefined();
    reading = box(10, 4);
    now = 40_000;
    expect(await budget.roomSince()).toBe(40_000);
});

test("work admitted since counts against every reading in the run, so it can leave no room at all", async () => {
    let now = 0;
    const budget = budgetOf(
        () => box(10, 8.75),
        () => now,
    );
    expect(await budget.roomSince()).toBe(0);
    now = 2_000;
    expect((await budget.admit({ ...person("ada"), owner: "a" })).verdict).toBe("run");
    now = 4_000;
    expect(await budget.roomSince()).toBeUndefined();
});

// Where no daemon answers (CI, a plain checkout), the scripts apply the same formula; it must give the same verdict.
test.each([
    ["roomy", box(16, 4)],
    ["short", box(16, 14.5)],
    ["paging", box(16, 10, 0, 5)],
    ["stalled", box(16, 4, 50)],
    ["unmeasured", { limitBytes: undefined, usedBytes: undefined, swapBytes: 0, stallPercent: 0, oomKills: undefined }],
] as const)("the fallback formula gives the daemon's verdict on a %s box", async (_case, reading) => {
    const daemon = await budgetOf(() => reading).admit({ workload: "toolchain", attended: false });
    const fallback = await askRoom({ workload: "toolchain", waitSeconds: 0, socketPath: "/nonexistent/room.sock", read: () => reading });
    expect(fallback.source).toBe("formula");
    expect(fallback.verdict).toBe(daemon.verdict);
});

// Held work is woken by events, not only by its interval (2026-10-20): each of these would otherwise wait a minute.
describe("held work wakes on events", () => {
    const quiet = { sampleMs: 0, waitIntervalMs: 60_000, waitDeadlineMs: 600_000, holderCheckMs: 0 };
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test("`changed` lets held work look again at once", async () => {
        let reading = box(16, 15.5);
        const budget = createResourceBudget({ ...quiet, read: async () => reading });
        const started = Date.now();
        const admitted = budget.admit({ ...background("a"), wait: {} });
        await realYield();
        reading = box(16, 4);
        budget.changed();
        expect((await admitted).verdict).toBe("run");
        expect(Date.now()).toBe(started);
        budget.stop();
    });

    test("a reservation whose process died frees its room within a holder check, with no event", async () => {
        const running = new Set([4242]);
        const budget = createResourceBudget({ ...quiet, holderCheckMs: 10, read: async () => box(16, 13.75), alive: (pid) => running.has(pid) });
        expect((await budget.admit({ ...background("holder"), pid: 4242 })).verdict).toBe("run");
        const admitted = budget.admit({ ...background("next"), wait: {} });
        await realYield();
        running.delete(4242);
        await advanceTimersByTimeAsync(10);
        expect((await admitted).verdict).toBe("run");
        budget.stop();
    });

    test("room for one goes to the work that waited longest, whichever waiter looks first", async () => {
        let reading = box(16, 15.5);
        const budget = createResourceBudget({ ...quiet, read: async () => reading });
        const later = new AbortController();
        // The first asks with a minute between looks; the second looks every millisecond and would win a race of timers.
        const first = budget.admit({ ...background("first"), wait: {} });
        await realYield();
        const second = budget.admit({ ...background("second"), wait: { intervalMs: 1, signal: later.signal } });
        await realYield();
        reading = box(16, 13.75);
        await advanceTimersByTimeAsync(1_000);
        expect((await first).verdict).toBe("run");
        later.abort();
        expect((await second).verdict).toBe("refuse");
        budget.stop();
    });
});

// 2026-12-07: the sampler runs while a run of readings is read (work running, an editor connected, a conversation held for
// memory, work held here), not on a daemon nobody uses.
describe("the sampler follows what reads a run of readings", () => {
    const quiet = { waitIntervalMs: 60_000, waitDeadlineMs: 600_000, holderCheckMs: 0 };
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test("it samples only while the activity it follows holds, from a reading at once", async () => {
        let reads = 0;
        const read = async (): Promise<MemoryReading> => {
            reads += 1;
            return box(16, 4);
        };
        const budget = createResourceBudget({ ...quiet, sampleMs: 10_000, read });
        const busy = activityCell();
        budget.follow(busy);
        await advanceTimersByTimeAsync(60 * 60_000);
        expect(reads).toBe(0);
        busy.set(true);
        await advanceTimersByTimeAsync(60_000);
        expect(reads).toBe(7);
        busy.set(false);
        await advanceTimersByTimeAsync(60_000);
        expect(reads).toBe(7);
        budget.stop();
    });

    test("work held for room keeps it sampling whatever it follows, each reading a look for that work", async () => {
        let reading = box(16, 15.5);
        let reads = 0;
        const read = async (): Promise<MemoryReading> => {
            reads += 1;
            return reading;
        };
        const budget = createResourceBudget({ ...quiet, sampleMs: 2_000, read });
        budget.follow(activityCell());
        const admitted = budget.admit({ ...background("a"), wait: {} });
        await realYield();
        reading = box(16, 4);
        await advanceTimersByTimeAsync(10_000);
        expect((await admitted).verdict).toBe("run");
        // Nothing held any more: it rests.
        const settled = reads;
        await advanceTimersByTimeAsync(60_000);
        expect(reads).toBe(settled);
        budget.stop();
    });
});
