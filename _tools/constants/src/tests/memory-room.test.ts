import {
    askRoom,
    costBytesOf,
    EASED_BYTES,
    freeBytesOf,
    hostFloorBytes,
    hostRoomBytes,
    isRoomSize,
    judge,
    type MemoryReading,
    movesDisk,
    readingFrom,
    STUCK_MS,
    stuckWait,
    swapFullOf,
    waitWords,
} from "../memory-room.mjs";

const GIB = 1024 ** 3;
const CG = "/sys/fs/cgroup";
const WL = `${CG}/workload`;

// The files a reading is made of, as a reader answering from a table; anything absent reads as a missing file.
const reading = (files: Record<string, string>): MemoryReading => readingFrom((path) => files[path]);
const bytes = (gib: number): string => `${gib * GIB}\n`;
const meminfo = (total: number, available: number, swapTotal = 0, swapFree = 0): string =>
    Object.entries({ MemTotal: total, MemAvailable: available, SwapTotal: swapTotal, SwapFree: swapFree })
        .map(([key, gib]) => `${key}:       ${gib * 1024 * 1024} kB\n`)
        .join("");
const psi = (avg10: number, avg60: number): string => `some avg10=99.00 avg60=99.00\nfull avg10=${avg10} avg60=${avg60} avg300=1\n`;

describe("the reading", () => {
    test("the limit is memory.high, else memory.max, else the machine's memory, and never past the machine's", () => {
        const limit = (high: string, max: string): number | undefined =>
            reading({ "/proc/meminfo": meminfo(64, 60), [`${CG}/memory.high`]: high, [`${CG}/memory.max`]: max }).limitBytes;
        expect([limit(bytes(18), bytes(20)), limit("max\n", bytes(20)), limit("max\n", "max\n"), limit("max\n", bytes(128))]).toEqual([18, 20, 64, 64].map((gib) => gib * GIB));
        expect(reading({}).limitBytes).toBeUndefined();
    });

    test("used is the working set plus swap, and free counts the resident part alone, never past what the machine has", () => {
        const read = reading({
            "/proc/meminfo": meminfo(64, 60, 8, 6),
            [`${CG}/memory.max`]: bytes(16),
            [`${CG}/memory.current`]: bytes(10),
            [`${CG}/memory.stat`]: `anon 1\nfile 2\ninactive_file ${bytes(3)}`,
            [`${CG}/memory.swap.current`]: bytes(2),
            [`${CG}/memory.events`]: "low 0\nhigh 4\nmax 12\noom 1\noom_kill 2\n",
        });
        // No memory.swap.max: what is swapped plus the machine's free swap bounds it.
        expect(read).toMatchObject({ limitBytes: 16 * GIB, usedBytes: 9 * GIB, swapBytes: 2 * GIB, swapLimitBytes: 8 * GIB, stallPercent: 0, ioStallPercent: 0, oomKills: 2 });
        expect(freeBytesOf(read)).toBe(9 * GIB);
        expect(freeBytesOf({ ...read, availableBytes: 3 * GIB })).toBe(3 * GIB);
    });

    // A hosted machine's daemon may sit in the root cgroup, which keeps no memory.current or memory.max.
    test("at a root cgroup the machine's figures and pressure stand in for the cgroup's, which win where it keeps them", () => {
        const machine = { "/proc/meminfo": meminfo(8, 3, 2, 1.5), "/proc/pressure/memory": psi(25.5, 1), "/proc/pressure/io": psi(3, 2) };
        expect(reading(machine)).toEqual({
            limitBytes: 8 * GIB,
            usedBytes: 5.5 * GIB,
            swapBytes: 0.5 * GIB,
            swapLimitBytes: 2 * GIB,
            availableBytes: 3 * GIB,
            stallPercent: 25.5,
            stallSustainedPercent: 1,
            ioStallPercent: 3,
            ioStallSustainedPercent: 2,
            oomKills: undefined,
        });
        expect(reading({ ...machine, [`${CG}/memory.pressure`]: psi(12.25, 7.5), [`${CG}/io.pressure`]: psi(41.86, 22.5) })).toMatchObject({
            stallPercent: 12.25,
            stallSustainedPercent: 7.5,
            ioStallPercent: 41.86,
            ioStallSustainedPercent: 22.5,
        });
    });

    // (2026-11-05) A 16 GiB sandbox as the entrypoint bounds it: the workload leaf, where everything the gate admits runs, is
    // walled at 12.5 GiB with 4 GiB of swap. Judged by the container alone, a build met the leaf's OOM kill instead of a wait.
    const bounded = (sandbox: { resident: number; swap: number }, leaf: { resident: number; swap: number }): Record<string, string> => ({
        "/proc/meminfo": meminfo(32, 20, 34, 30),
        [`${CG}/memory.high`]: bytes(14.5),
        [`${CG}/memory.max`]: bytes(16),
        [`${CG}/memory.current`]: bytes(sandbox.resident + 0.5),
        [`${CG}/memory.stat`]: `inactive_file ${bytes(0.5)}`,
        [`${CG}/memory.swap.current`]: bytes(sandbox.swap),
        [`${CG}/memory.swap.max`]: "max\n",
        [`${WL}/memory.max`]: bytes(12.5),
        [`${WL}/memory.current`]: bytes(leaf.resident + 0.25),
        [`${WL}/memory.stat`]: `inactive_file ${bytes(0.25)}`,
        [`${WL}/memory.swap.current`]: bytes(leaf.swap),
        [`${WL}/memory.swap.max`]: bytes(4),
    });

    test("the workload leaf's wall, plus what runs outside it, is the limit where it is lower than the container's", () => {
        const files = bounded({ resident: 12, swap: 1 }, { resident: 10.75, swap: 1 });
        const read = reading(files);
        // 12.5 GiB for the leaf and the daemon's 1.25 beside it; used is still the whole sandbox's, and free the leaf's own room.
        expect(read).toMatchObject({ limitBytes: 13.75 * GIB, usedBytes: 13 * GIB, swapBytes: GIB, swapLimitBytes: 4 * GIB });
        expect(freeBytesOf(read)).toBe(1.75 * GIB);
        // Outside the leaf grown past what the container leaves it: the container's own limit is the lower, and stands.
        expect(reading(bounded({ resident: 13, swap: 0 }, { resident: 9, swap: 0 })).limitBytes).toBe(14.5 * GIB);
        // Absent, unbounded, or with no charge to tell inside from outside by, the leaf is no wall.
        const container = Object.fromEntries(Object.entries(files).filter(([path]) => !path.startsWith(WL)));
        const alone = reading(container);
        expect(alone).toMatchObject({ limitBytes: 14.5 * GIB, swapLimitBytes: 31 * GIB });
        expect(reading({ ...files, [`${WL}/memory.max`]: "max\n", [`${WL}/memory.swap.max`]: "max\n" })).toEqual(alone);
        expect(reading({ ...container, [`${WL}/memory.max`]: bytes(1), [`${WL}/memory.swap.max`]: bytes(1) })).toEqual(alone);
    });

    test("the leaf's swap bound is swap's limit, and once it is nearly spent the leaf is judged by its own pages", () => {
        // 3.75 of the leaf's 4 GiB swapped, and 0.25 GiB swapped outside it (a Docker container beside the leaves).
        const read = reading(bounded({ resident: 7.25, swap: 4 }, { resident: 6, swap: 3.75 }));
        expect(read.swapLimitBytes).toBe(4.25 * GIB);
        // Free is the leaf's wall less its own resident and swapped pages, 12.5 − 6 − 3.75 GiB.
        expect(freeBytesOf(read)).toBe(2.75 * GIB);
    });

    test("what the kernel would take back from the PC under it is its free blocks of the reporting order and up", () => {
        const order = "/sys/module/page_reporting/parameters/page_reporting_order";
        const buddyinfo = "Node 0, zone    DMA32     7      0      2      1 \nNode 0, zone   Normal   100     50     10      3 \n";
        const reportable = (files: Record<string, string>): number | undefined => reading(files).reportableBytes;
        // Order 2: twelve blocks of four pages and four of eight.
        expect(reportable({ "/proc/buddyinfo": buddyinfo, [order]: "2\n" })).toBe((12 * 4 + 4 * 8) * 4096);
        // A kernel that reports no pages, or whose order no block reaches (the unset parameter reads as the largest number).
        expect([reportable({ "/proc/buddyinfo": buddyinfo }), reportable({ [order]: "2\n" }), reportable({ "/proc/buddyinfo": buddyinfo, [order]: "4294967295\n" })]).toEqual([undefined, undefined, undefined]);
    });

    // The reading of 2026-10-05 that started every turn: 12 GiB resident, 10 of 10 GiB swapped, a 20 GiB limit.
    test("swapped pages count against the limit only once swap is nearly full", () => {
        const full = { limitBytes: 20 * GIB, usedBytes: 22 * GIB, swapBytes: 10 * GIB, swapLimitBytes: 10 * GIB, availableBytes: 7 * GIB, stallPercent: 1.7, oomKills: undefined };
        expect(freeBytesOf(full)).toBe(0);
        expect(judge(full, { workload: "agentRuntime", attended: true })).toMatchObject({
            verdict: "refuse",
            diagnosis: "Sandbox memory is low: 12.0 GiB resident + 10.0 GiB swapped, against 20.0 GiB, with swap full",
            memory: { limitBytes: 20 * GIB, residentBytes: 12 * GIB, swapBytes: 10 * GIB },
        });
        expect(freeBytesOf({ ...full, swapLimitBytes: 16 * GIB })).toBe(7 * GIB);
        // Swap off or unbounded is never full.
        expect([swapFullOf({ ...full, swapBytes: 0, swapLimitBytes: 0 }), swapFullOf({ ...full, swapLimitBytes: undefined })]).toEqual([false, false]);
    });
});

type Ask = Parameters<typeof judge>[1];

describe("the verdict", () => {
    const build: Ask = { workload: "toolchain", attended: false };
    const child: Ask = { workload: "agentRuntime", attended: false };
    const turn: Ask = { workload: "agentRuntime", attended: true };
    const free = (gib: number, over: Partial<MemoryReading> = {}): MemoryReading => ({ limitBytes: 10 * GIB, usedBytes: (10 - gib) * GIB, swapBytes: 0, stallPercent: 0, oomKills: undefined, ...over });

    // An agent turn takes 0.75 GiB and a toolchain command 1; work nobody waits on leaves a person's 1 GiB beside it.
    test.each<[what: string, freeGib: number, ask: Ask, verdict: string, needGib: number]>([
        ["a build with a person's turn free beside it", 2, build, "run", 2],
        ["a build once a byte of that is reserved", 2, { ...build, reservedBytes: 1 }, "wait", 2],
        ["a person's turn in what others left", 0.75, turn, "run", 0.75],
        ["a person's turn with too little", 0.7, turn, "refuse", 0.75],
        ["a child nobody watches", 1, child, "wait", 1.75],
        ["a child of a turn a person watches, whom it already serves", 1, { ...child, reserve: false }, "run", 0.75],
        ["that child, still held rather than refused", 1, { ...child, reserve: false, reservedBytes: 0.5 * GIB }, "wait", 0.75],
        ["a turn at the price its caller learned", 1.5, { ...child, costBytes: 0.5 * GIB }, "run", 1.5],
        ["a run aimed at named files", 1.6, { ...build, size: "targeted" }, "run", 1.5],
        ["the editor's typecheck at its measured peak", 7, { ...build, size: "editor-typecheck" }, "wait", 8],
        ["a price a project declares", 7, { ...build, size: "6144m" }, "run", 7],
        ["a size on anything but a toolchain command", 1.75, { ...child, size: "targeted" }, "run", 1.75],
    ])("%s", (_what, freeGib, ask, verdict, needGib) => {
        expect(judge(free(freeGib), ask)).toMatchObject({ verdict, needBytes: needGib * GIB });
    });

    test("a sandbox that measures nothing has no opinion, and runs", () => {
        expect(judge({ limitBytes: undefined, usedBytes: undefined, swapBytes: 0, stallPercent: 0, oomKills: undefined }, build).verdict).toBe("run");
    });

    // The disk holds work nobody waits on that moves much of it, and never a person's turn; memory pressure holds both. A
    // minute's average catches what flickers under the ten-second bar, and says nothing once the stall is over.
    test.each<[stall: Partial<MemoryReading>, build: string, turn: string]>([
        [{ stallPercent: 20 }, "wait", "refuse"],
        [{ stallPercent: 17.6, stallSustainedPercent: 12.4 }, "wait", "refuse"],
        [{ stallPercent: 17.6, stallSustainedPercent: 9.9 }, "run", "run"],
        [{ stallPercent: 4.9, stallSustainedPercent: 24 }, "run", "run"],
        [{ ioStallPercent: 41.86, ioStallSustainedPercent: 12 }, "wait", "run"],
        [{ ioStallPercent: 25, ioStallSustainedPercent: 21 }, "wait", "run"],
        [{ ioStallPercent: 29, ioStallSustainedPercent: 19 }, "run", "run"],
    ])("with room and a stall of %j", (stall, held, attended) => {
        const judged = judge(free(9, stall), { ...build, movesDisk: true });
        expect([judged.verdict, judge(free(9, stall), turn).verdict]).toEqual([held, attended]);
        // Named apart from memory: the daemon lets the disk hold work only so long.
        const byDisk = stall.stallPercent === undefined;
        expect([judged.disk, judged.stalled]).toEqual(held === "run" ? [undefined, undefined] : byDisk ? [true, undefined] : [undefined, true]);
        // A type check or a test run, which moves little, is held by memory alone.
        expect(judge(free(9, stall), build).verdict).toBe(byDisk ? "run" : held);
    });

    test("which rules' commands move enough of the disk to wait for it", () => {
        expect(["cargo", "dependency-install", "bun-test", "typechecker", ""].filter(movesDisk)).toEqual(["cargo", "dependency-install"]);
    });

    // (2026-12-26) Another sandbox in the same VM took 19 GiB in sixteen minutes, and work was admitted into what it was taking.
    test("what others on the machine are taking of it is kept out of the free memory, and named", () => {
        const taken = free(9, { availableBytes: 5 * GIB, othersTookBytes: 3.5 * GIB });
        expect(freeBytesOf(taken)).toBe(1.5 * GIB);
        expect(judge(taken, build)).toMatchObject({
            verdict: "wait",
            freeBytes: 1.5 * GIB,
            diagnosis: "Sandbox memory is low: the machine it runs on has 5.0 GiB available, 3.5 GiB of it kept for other work there, which took that much in the last two minutes",
        });
        expect(judge({ ...taken, othersTookBytes: 3 * GIB }, build).verdict).toBe("run");
    });

    // (2026-12-26) What the other sandboxes on the pool hold for work their gates admitted, as the computer's daemon keeps
    // it: not available here either, and said as the machine having that much less, in the same words.
    test("what the other sandboxes on the pool hold past what others took is kept out of the free memory too", () => {
        const taken = free(9, { availableBytes: 5.5 * GIB, othersTookBytes: 2 * GIB, othersHeldBytes: 2 * GIB });
        expect(freeBytesOf(taken)).toBe(1.5 * GIB);
        expect(judge(taken, build)).toMatchObject({
            verdict: "wait",
            freeBytes: 1.5 * GIB,
            diagnosis: "Sandbox memory is low: the machine it runs on has 3.5 GiB available, 2.0 GiB of it kept for other work there, which took that much in the last two minutes",
        });
        expect(judge(free(9, { availableBytes: 5 * GIB, othersHeldBytes: 4 * GIB }), build).diagnosis).toBe("Sandbox memory is low: the machine it runs on has 1.0 GiB available");
        expect(judge({ ...taken, othersHeldBytes: 1.5 * GIB }, build).verdict).toBe("run");
    });

    // (2026-11-02) The sandbox's VM had room while Windows under it had 1.1 GB left and froze. (2026-11-26) Charged its whole
    // cost, work waited all day on a host whose memory the VM already held: it is charged what the VM would take back.
    // (2026-12-26) What must be left is the 1.5 GiB the host thrashed under and 1 more, an agent turn down to the 1.5 alone.
    test.each<[what: string, host: { availableGib: number; reportableGib?: number }, ask: Ask, verdict: string]>([
        ["a build that would take the host under its reserve", { availableGib: 1.1 }, build, "wait"],
        ["a build the host has its own cost for, a person's share being the sandbox's", { availableGib: 3.5 }, build, "run"],
        ["a build beside another's reservation", { availableGib: 4.4 }, { ...build, reservedBytes: GIB }, "wait"],
        ["an agent turn the host has room for above its floor", { availableGib: 2.25 }, child, "run"],
        ["an agent turn that would take the host under its floor", { availableGib: 2.2 }, child, "wait"],
        ["a person's turn, whatever the host has", { availableGib: 1.1 }, turn, "run"],
        ["a build whose memory the VM never handed back", { availableGib: 2, reportableGib: 0 }, { ...build, size: "cargo-build" }, "run"],
        ["a build that would take some back from a host under its line", { availableGib: 2, reportableGib: 0.5 }, { ...build, size: "cargo-build" }, "wait"],
        ["one that would take no more than the host has above it", { availableGib: 4, reportableGib: 0.5 }, { ...build, size: "cargo-build" }, "run"],
        ["work after another took part of what was handed back", { availableGib: 3.9, reportableGib: 1.5 }, { ...build, reservedBytes: GIB }, "wait"],
        ["work after others took all of it", { availableGib: 3.9, reportableGib: 1.5 }, { ...build, reservedBytes: 1.5 * GIB }, "run"],
    ])("the machine under the sandbox: %s", (_what, { availableGib, reportableGib }, ask, verdict) => {
        const host = {
            name: "rog",
            availableBytes: availableGib * GIB,
            totalBytes: 32 * GIB,
            reserveBytes: 3.2 * GIB,
            ...(reportableGib === undefined ? {} : { vmReportableBytes: reportableGib * GIB }),
        };
        const judged = judge(free(20, { limitBytes: 30 * GIB, usedBytes: 10 * GIB, host }), ask);
        expect(judged.verdict).toBe(verdict);
        expect(judged.host).toBe(verdict === "wait" ? true : undefined);
        // This kernel's own free blocks, read now, stand before what the host's agent last read of them.
        expect(judge(free(20, { limitBytes: 30 * GIB, usedBytes: 10 * GIB, host: { ...host, vmReportableBytes: 9 * GIB }, reportableBytes: 0 }), ask).verdict).toBe("run");
        // A sandbox that measures nothing still answers to its host.
        expect(judge({ limitBytes: undefined, usedBytes: undefined, swapBytes: 0, stallPercent: 0, oomKills: undefined, host }, ask).verdict).toBe(verdict);
    });

    test.each<[string, { availableGib: number; vmReportableGib?: number; reportableGib?: number; reservedGib?: number }, number | undefined]>([
        ["below the 1.5 GiB floor: nothing left", { availableGib: 1.2 }, 0],
        ["below 1.5 GiB even with 0 reportable: still 0", { availableGib: 1.2, reportableGib: 0 }, 0],
        ["between floor and 2.5 GiB heavy line: leaves room above the floor", { availableGib: 2.0 }, 0.5],
        ["above 2.5 GiB without reportable: leaves room above the floor", { availableGib: 3.1 }, 1.6],
        ["above 2.5 GiB with small reportable so taking all of it stays >= 2.5 GiB: host does not bind", { availableGib: 3.1, reportableGib: 0.5 }, undefined],
        ["above 2.5 GiB with large reportable so taking it crosses 2.5 GiB: leaves room above the floor", { availableGib: 3.1, reportableGib: 2.5 }, 1.6],
        ["live reportableBytes stands before vmReportableBytes", { availableGib: 3.1, vmReportableGib: 3.0, reportableGib: 0.5 }, undefined],
        ["reserved bytes reduce host room only up to reportable", { availableGib: 3.5, reportableGib: 2.0, reservedGib: 1.0 }, 1.0],
        ["reserved bytes above reportable are capped at reportable", { availableGib: 3.5, reportableGib: 1.5, reservedGib: 3.0 }, 0.5],
    ])("hostRoomBytes: %s", (_what, { availableGib, vmReportableGib, reportableGib, reservedGib = 0 }, expectedGib) => {
        const host: { availableBytes: number; reserveBytes: number; vmReportableBytes?: number } = {
            availableBytes: availableGib * GIB,
            reserveBytes: 3.2 * GIB,
        };
        if (vmReportableGib !== undefined) {
            host.vmReportableBytes = vmReportableGib * GIB;
        }
        expect(hostFloorBytes(host)).toBe(1.5 * GIB);
        const room = hostRoomBytes(host, reservedGib * GIB, reportableGib === undefined ? undefined : reportableGib * GIB);
        if (expectedGib === undefined) {
            expect(room).toBeUndefined();
        } else {
            expect(room).toBeCloseTo(expectedGib * GIB, 0);
        }
    });

    test("a size is a name the gate knows or MiB, and prices a toolchain command only", () => {
        expect(["targeted", "cargo-build", "6144m"].every(isRoomSize)).toBe(true);
        expect(["huge", "toString", "0m", "6144", "6g", "-1m", "99999999m"].filter(isRoomSize)).toEqual([]);
        expect(costBytesOf("service", "6144m")).toBe(costBytesOf("service"));
    });
});

describe("waiting", () => {
    // Most of ~50 hours of waits in three days ended "still short ... starting anyway" (2026-11-17); then a build started beside
    // one whose reservation its own growth had absorbed, and was killed (2026-12-08).
    test("a wait is given up after STUCK_MS with nothing easing, reserved or running; any of them starts the window again", () => {
        const stuck = stuckWait();
        const steps: [at: number, freeBytes: number, reservedBytes: number, running: number, givesUp: boolean][] = [
            [0, 2 * GIB, 0, 0, false],
            [STUCK_MS - 1, 2 * GIB, 0, 0, false],
            [STUCK_MS, 2 * GIB + EASED_BYTES, 0, 0, false],
            [2 * STUCK_MS, 2 * GIB, 7 * GIB, 0, false],
            [3 * STUCK_MS, 2 * GIB, 0, 1, false],
            [4 * STUCK_MS - 1, 2 * GIB, 0, 0, false],
            [4 * STUCK_MS, 2.1 * GIB, 0, 0, true],
        ];
        for (const [at, freeBytes, reservedBytes, running, givesUp] of steps) {
            expect(stuck.observe({ freeBytes, reservedBytes, running }, at), String(at)).toBe(givesUp);
        }
    });

    test("with no daemon to ask, the formula holds a command to its deadline, or until waiting cannot help", async () => {
        const read = (): MemoryReading => ({ limitBytes: 10 * GIB, usedBytes: 9.9 * GIB, swapBytes: 0, stallPercent: 0, oomKills: undefined });
        const nobody = { socketPath: "/nonexistent/room.sock", intervalMs: 5, read };
        const diagnosis = "Sandbox memory is low: 9.9 GiB of 10.0 GiB used";
        const deadline = await askRoom({ ...nobody, waitSeconds: 0.02 });
        expect(deadline).toMatchObject({ verdict: "wait", source: "formula", diagnosis, waitedFor: diagnosis });
        expect(deadline.stuck).toBeUndefined();
        expect(await askRoom({ ...nobody, waitSeconds: 600, stuckMs: 50 })).toMatchObject({ verdict: "wait", stuck: true });
        expect(await askRoom({ ...nobody, read: () => ({ ...read(), usedBytes: GIB }), waitSeconds: 600 })).toMatchObject({ verdict: "run" });
    });

    test("a command that never waited is told nothing, one that did is told why", () => {
        expect(waitWords("cargo", { verdict: "run", waitedMs: 0, freeBytes: GIB })).toBeUndefined();
        expect(waitWords("cargo", { verdict: "run", waitedMs: 27_000, freeBytes: 10.1 * GIB, waitedFor: "the disk" })).toBe(
            "[memory-room] cargo: waited 27s for memory (the disk), 10.1 GiB free — starting.",
        );
    });
});
