import type { HostReserve } from "@intentic/sandbox-contract/schemas/host-reserve";
import type { MachineConfig } from "../../../environments/machine.js";
import { ACT_AGAIN_MS, LIFT_AFTER_MS, SETTLE_MS } from "./host-reserve-plan.js";
import {
    CONSUMERS_STALE_MS,
    diskActArgs,
    diskKeptArgs,
    diskMeasureArgs,
    diskReadArgs,
    type HostReserveDeps,
    hostReserveRound,
    MEASURE_RETRY_MS,
    measureDue,
    newHostReserveState,
    RELIEVE_AGAIN_MS,
    reliefDue,
    SHARES_STALE_MS,
} from "./host-reserve.js";
import type { IcRun } from "../ic-rounds.js";

/* The host reserve's ROUNDS, with ic faked by what it answers to each command line and the files kept in memory: what it
   clears, whom it rejects and lifts, what it writes, and the words. No timers, no ic, no disk. */

const GB = 1_000_000_000;
const GIB = 1024 ** 3;
const MIN = 60_000;
const HOUR = 60 * MIN;
const TOTAL = 1000 * GIB;
const C_TOTAL = 952.7 * GB;
// omen's reserve by default: a tenth of C:.
const RESERVE = Math.floor(C_TOTAL / 10);

const said = (answer: Record<string, unknown>): IcRun => ({ code: 0, output: JSON.stringify(answer) });

// One `ic engine disk --json` answer for the engine's own disk at `level` with `left` GiB left, on a C: with `free` bytes.
const measured = (level: string, left: number, extra: Record<string, unknown> = {}, free = 500 * GB): IcRun =>
    said({
        engine: "dockerDesktop",
        state: "measured",
        level,
        diskLevel: level,
        totalBytes: TOTAL,
        availableBytes: left * GIB,
        diskTotalBytes: TOTAL,
        diskAvailableBytes: left * GIB,
        freeBytes: left * GIB,
        host: { drive: "C:\\", freeBytes: free, totalBytes: C_TOTAL, backingBytes: TOTAL - left * GIB, sparse: true },
        ...extra,
    });

const OWNERS = [
    { kind: "runner", id: "runner-omen", bytes: 191 * GB },
    { kind: "runner", id: "runner-omen-runner", bytes: 103 * GB },
    { kind: "sandbox", id: "sandbox-a4ba63bf2aa5", bytes: 430 * GB },
];
const CONSUMERS = [
    { kind: "volume", bytes: 430 * GIB, owner: { kind: "sandbox", id: "sandbox-a4ba63bf2aa5" }, what: "sandbox a4ba63bf2aa5's history volume" },
    { kind: "buildCache", bytes: 82 * GIB, what: "the build cache" },
    { kind: "volume", bytes: 86 * GB, owner: { kind: "runner", id: "runner-omen" }, what: "runner omen's history volume" },
];

const fakeIc = (answers: Record<string, IcRun>) => {
    const calls: string[] = [];
    const run: HostReserveDeps["run"] = async (args) => {
        const line = args.join(" ");
        calls.push(line);
        return await Promise.resolve(answers[line] ?? { code: 1, output: `no answer for ${line}` });
    };
    return { calls, run };
};

interface KeeperOptions {
    readonly config?: MachineConfig;
    readonly at?: number;
    readonly prior?: string;
    readonly fleetKeeps?: boolean;
}

// The files the round wrote, in order.
interface Written {
    readonly reserve: HostReserve[];
    readonly compact: string[];
}

const keeper = (answers: Record<string, IcRun>, { config = {}, at = 10 * HOUR, prior, fleetKeeps = false }: KeeperOptions = {}) => {
    const ic = fakeIc(answers);
    const lines: string[] = [];
    const clock = { now: at };
    const files: Written = { reserve: [], compact: [] };
    const deps: HostReserveDeps = {
        run: ic.run,
        config: async () => await Promise.resolve(config),
        readReserve: async () => await Promise.resolve(prior),
        writeReserve: async (file) => {
            files.reserve.push(file);
            await Promise.resolve();
        },
        requestCompaction: async (text) => {
            files.compact.push(text);
            await Promise.resolve();
        },
        fleetKeeps: () => fleetKeeps,
        log: (line) => lines.push(line),
        now: () => clock.now,
    };
    const state = newHostReserveState();
    return { state, deps, lines, calls: ic.calls, clock, answers, files, round: async (): Promise<number> => await hostReserveRound(state, deps) };
};

const READ = diskReadArgs().join(" ");
const KEPT = diskKeptArgs().join(" ");
const RESERVE_ACT = diskActArgs({ relieve: true, relieveLevel: "critical", trim: true }).join(" ");
const RELIEVE = diskActArgs({ relieve: true, relieveLevel: undefined, trim: false }).join(" ");
const MEASURE = diskMeasureArgs().join(" ");

test("the command lines: the cheap read, the first read with the kept measurement, one act, and the background measurement", () => {
    expect(diskReadArgs()).toEqual(["engine", "disk", "--json"]);
    expect(diskKeptArgs()).toEqual(["engine", "disk", "--json", "--consumers", "--kept"]);
    expect(diskActArgs({ relieve: true, relieveLevel: "critical", trim: true })).toEqual([
        "engine",
        "disk",
        "--json",
        "--relieve",
        "--relieve-level",
        "critical",
        "--trim",
        "--consumers",
        "--kept",
    ]);
    expect(diskActArgs({ relieve: false, relieveLevel: "critical", trim: true }, true)).toEqual(["engine", "disk", "--json", "--consumers", "--kept"]);
    expect(diskMeasureArgs()).toEqual(["engine", "disk", "--json", "--consumers", "--max-age", "360"]);
});

describe("the reserve", () => {
    test("every round writes the reserve and the room, and names the runners by the kept measurement", async () => {
        const run = keeper({ [KEPT]: measured("ok", 600, { owners: OWNERS, consumers: CONSUMERS, consumersAt: 9 * HOUR }), [READ]: measured("ok", 600) });
        expect(await run.round()).toBe(MIN);
        await run.round();
        expect(run.calls).toEqual([KEPT, READ]);
        expect(run.files.reserve).toHaveLength(2);
        expect(run.files.reserve[1]).toMatchObject({
            drive: "C:\\",
            driveFreeBytes: 500 * GB,
            reserveBytes: RESERVE,
            roomBytes: 500 * GB - RESERVE,
            rejected: [],
            runners: [
                { slug: "runner-omen", bytes: 191 * GB },
                { slug: "runner-omen-runner", bytes: 103 * GB },
            ],
            measuredAt: 9 * HOUR,
            diskTotalBytes: TOTAL,
            sandboxes: [
                { slug: "sandbox-a4ba63bf2aa5", bytes: 430 * GB },
                { slug: "runner-omen", bytes: 191 * GB },
                { slug: "runner-omen-runner", bytes: 103 * GB },
            ],
        });
        expect(run.lines).toEqual([]);
    });

    test("under the reserve: clear and trim, then reject the heaviest runner, the next only after the settle window, then say nobody is left", async () => {
        const short = (extra: Record<string, unknown> = {}): IcRun => measured("ok", 600, { owners: OWNERS, consumers: CONSUMERS, consumersAt: 9 * HOUR, ...extra }, 50 * GB);
        const run = keeper({
            [KEPT]: short(),
            [READ]: short(),
            [RESERVE_ACT]: short({ relieved: [{ what: "build cache", bytes: 3 * GIB }], trim: { ok: true, said: "/t: 3 GiB trimmed" } }),
        });
        await run.round();
        expect(run.calls).toEqual([KEPT, RESERVE_ACT]);
        expect(run.lines).toEqual([
            "host reserve: C:\\ has 46.6 GB free of 887.3 GB, under the 88.7 GB kept for this computer's owner and CI. Cleared build cache 3.0 GB. Rejected runner omen (177.9 GB on the engine's disk): it takes no new work and gives back what it can until the drive has room again.",
        ]);
        expect(run.files.reserve.at(-1)?.rejected).toEqual([
            {
                slug: "runner-omen",
                since: 10 * HOUR,
                reason: "C:\\ has 46.6 GB free of 887.3 GB, under the 88.7 GB kept for this computer's owner and CI; this runner takes the most of the rest (177.9 GB)",
            },
        ]);
        // Within ACT_AGAIN_MS: only the read, and the file still names the rejection.
        run.clock.now += ACT_AGAIN_MS - 1;
        await run.round();
        expect(run.calls.at(-1)).toBe(READ);
        // The next act trims what the rejected runner gave back; the settle window is not over yet.
        run.clock.now += 1;
        await run.round();
        expect(run.calls.at(-1)).toBe(RESERVE_ACT);
        expect(run.files.reserve.at(-1)?.rejected.map((rejection) => rejection.slug)).toEqual(["runner-omen"]);
        run.clock.now = 10 * HOUR + SETTLE_MS;
        await run.round();
        expect(run.files.reserve.at(-1)?.rejected.map((rejection) => rejection.slug)).toEqual(["runner-omen", "runner-omen-runner"]);
        expect(run.lines.at(-1)).toContain("Rejected runner omen-runner (95.9 GB");
        run.clock.now += SETTLE_MS;
        await run.round();
        expect(run.lines.at(-1)).toContain(
            "No runner is left to reject: every one measured here is rejected already, so what fills the drive is the owner's or CI's (biggest on the engine's disk: sandbox a4ba63bf2aa5's history volume 430.0 GB, the build cache 82.0 GB, runner omen's history volume 80.1 GB).",
        );
        // An act that clears nothing new says nothing.
        const told = run.lines.length;
        run.answers[RESERVE_ACT] = short();
        run.clock.now += ACT_AGAIN_MS;
        await run.round();
        expect(run.lines).toHaveLength(told);
        // The owner's own sandbox was never rejected.
        expect(run.files.reserve.at(-1)?.rejected.some((rejection) => rejection.slug.startsWith("sandbox-"))).toBe(false);
    });

    test("where the CI fleet service keeps the drive, under the reserve it only trims, and still rejects", async () => {
        const short = measured("ok", 600, { owners: OWNERS, consumers: CONSUMERS, consumersAt: 9 * HOUR }, 50 * GB);
        const trimOnly = diskActArgs({ relieve: false, relieveLevel: "critical", trim: true }).join(" ");
        const run = keeper({ [KEPT]: short, [trimOnly]: short }, { fleetKeeps: true });
        await run.round();
        expect(run.calls).toEqual([KEPT, trimOnly]);
        expect(run.files.reserve.at(-1)?.rejected.map((rejection) => rejection.slug)).toEqual(["runner-omen"]);
    });

    test("back over the reserve is said once, and a rejection lifts only after the margin has held for the window, then persists none", async () => {
        const prior = JSON.stringify({
            v: 1,
            at: 1,
            drive: "C:\\",
            driveTotalBytes: C_TOTAL,
            driveFreeBytes: 50 * GB,
            reserveBytes: RESERVE,
            roomBytes: 0,
            rejected: [{ slug: "runner-omen", since: 9 * HOUR, reason: "C:\\ was short" }],
        });
        const run = keeper({ [KEPT]: measured("ok", 600, {}, 100 * GB), [READ]: measured("ok", 600, {}, 100 * GB) }, { prior });
        await run.round();
        // Read back across the restart: still rejected, and over the reserve but short of the margin, nothing lifts.
        expect(run.files.reserve.at(-1)?.rejected.map((rejection) => rejection.slug)).toEqual(["runner-omen"]);
        run.answers[READ] = measured("ok", 600, {}, 200 * GB);
        run.clock.now += MIN;
        await run.round();
        run.clock.now += LIFT_AFTER_MS - 1;
        await run.round();
        expect(run.files.reserve.at(-1)?.rejected).toHaveLength(1);
        run.clock.now += 1;
        await run.round();
        expect(run.files.reserve.at(-1)?.rejected).toEqual([]);
        expect(run.lines.at(-1)).toContain("host reserve: lifted runner omen's rejection: C:\\ has had at least 110.9 GB free (the reserve and a margin) for 30 min");
    });

    test("a dip under the reserve says so once and is said back once", async () => {
        const run = keeper({ [KEPT]: measured("ok", 600, { consumersAt: 1, owners: [] }, 80 * GB), [RESERVE_ACT]: measured("ok", 600, { consumersAt: 1, owners: [] }, 80 * GB) });
        await run.round();
        expect(run.lines).toHaveLength(1);
        expect(run.lines[0]).toContain("No runner is left to reject");
        run.answers[READ] = measured("ok", 600, {}, 150 * GB);
        run.clock.now += MIN;
        await run.round();
        expect(run.lines.at(-1)).toBe("host reserve: C:\\ back over its reserve: 139.7 GB free, 88.7 GB kept.");
    });

    test("nothing measured yet: measured in the background, said once, and the heaviest rejected once it lands", async () => {
        const short = measured("ok", 600, {}, 50 * GB);
        const run = keeper({ [KEPT]: short, [READ]: short, [RESERVE_ACT]: short, [MEASURE]: measured("ok", 600, { owners: OWNERS, consumersAt: 10 * HOUR }, 50 * GB) });
        await run.round();
        expect(run.lines[0]).toContain("What each runner takes is being measured; the heaviest is rejected once it is known.");
        await run.state.measuring;
        expect(run.calls).toEqual([KEPT, RESERVE_ACT, MEASURE]);
        run.clock.now += ACT_AGAIN_MS;
        await run.round();
        expect(run.files.reserve.at(-1)?.rejected.map((rejection) => rejection.slug)).toEqual(["runner-omen"]);
    });

    test("a VHDX that is not sparse and holds a lot unused is put on wsl-maintenance's compaction list once a stretch", async () => {
        const dense = measured("ok", 600, { consumersAt: 1, owners: [], host: { drive: "C:\\", freeBytes: 50 * GB, totalBytes: C_TOTAL, backingBytes: 600 * GIB, sparse: false } }, 50 * GB);
        const run = keeper({ [KEPT]: dense, [READ]: dense, [RESERVE_ACT]: dense });
        await run.round();
        expect(run.files.compact).toHaveLength(1);
        expect(run.files.compact[0]).toContain("host reserve: C:\\ has 46.6 GB free");
        expect(run.lines[0]).toContain("Docker Desktop's virtual disk takes 200.0 GB more on C:\\ than it uses and is not sparse");
        run.clock.now += ACT_AGAIN_MS;
        await run.round();
        expect(run.files.compact).toHaveLength(1);
    });

    test("an ic from before the reserve's flags is asked again without them, and so for an hour", async () => {
        const short = measured("ok", 600, { consumersAt: 10 * HOUR, owners: [] }, 50 * GB);
        const plain = diskActArgs({ relieve: true, relieveLevel: "critical", trim: true }, true).join(" ");
        const run = keeper({ [KEPT]: short, [READ]: short, [RESERVE_ACT]: { code: 2, output: "error: unexpected argument '--relieve-level' found" }, [plain]: short });
        await run.round();
        expect(run.calls).toEqual([KEPT, RESERVE_ACT, plain]);
        run.clock.now += ACT_AGAIN_MS;
        await run.round();
        expect(run.calls.at(-1)).toBe(plain);
    });

    test("with clearing off, the reserve still trims, rejects and writes", async () => {
        const short = measured("ok", 600, { owners: OWNERS, consumersAt: 10 * HOUR }, 50 * GB);
        const trimOnly = diskActArgs({ relieve: false, relieveLevel: "critical", trim: true }).join(" ");
        const run = keeper({ [KEPT]: short, [trimOnly]: short }, { config: { engineDiskRelief: false } });
        await run.round();
        expect(run.calls).toEqual([KEPT, trimOnly]);
        expect(run.files.reserve.at(-1)?.rejected).toHaveLength(1);
    });

    test("an unreadable or unwatched engine writes no file, so the runners fall back to their own reading", async () => {
        const run = keeper({ [KEPT]: said({ engine: "dockerDesktop", state: "stopped", reason: "Docker Desktop is not running, so nothing is writing to its disk." }) });
        expect(await run.round()).toBe(10 * MIN);
        expect(run.files.reserve).toEqual([]);
        expect(run.lines).toEqual(["engine disk: not watched — Docker Desktop is not running, so nothing is writing to its disk."]);
        await run.round();
        expect(run.lines).toHaveLength(1);
        // A Linux host's ic reads no drive: the engine's disk is still kept, the reserve is not written.
        const linux = keeper({ [KEPT]: said({ engine: "intentic", state: "measured", level: "ok", totalBytes: TOTAL, availableBytes: 600 * GIB }) });
        await linux.round();
        expect(linux.files.reserve).toEqual([]);
    });

    test("an unreadable engine disk explains the repair once until a successful read", async () => {
        const run = keeper({ [KEPT]: said({ engine: "intentic", state: "unreadable", reason: "getpwnam(root) failed 5", host: { drive: "C:\\" } }) });
        await run.round();
        await run.round();
        expect(run.lines).toEqual([
            "engine disk: the engine's disk cannot be read — getpwnam(root) failed 5. The Windows drive under it may have filled and left WSL with a broken attachment. Free space on Windows drive C:\\ if it is short, then run ic engine restart --wsl (it restarts Docker Desktop too).",
        ]);
    });
});

describe("the engine's own disk", () => {
    test("a level crossed is cleared and told once with what takes the space, then left alone while it stands; back to ok is said", async () => {
        const low = measured("low", 80);
        const run = keeper({
            [KEPT]: low,
            [READ]: low,
            [RELIEVE]: measured("low", 92, { relieved: [{ what: "build cache", bytes: 12 * GIB }], consumers: CONSUMERS, consumersAt: 10 * HOUR - 20 * MIN }),
        });
        await run.round();
        expect(run.calls).toEqual([KEPT, RELIEVE]);
        expect(run.lines).toEqual([
            "engine disk: low — 80.0 GB of 1000.0 GB left to write (8%). Cleared build cache 12.0 GB. Biggest: sandbox a4ba63bf2aa5's history volume 430.0 GB, the build cache 82.0 GB, runner omen's history volume 80.1 GB (measured 20 min ago).",
        ]);
        run.clock.now += RELIEVE_AGAIN_MS;
        await run.round();
        expect(run.calls.at(-1)).toBe(READ);
        run.answers[READ] = measured("ok", 300);
        await run.round();
        expect(run.lines.at(-1)).toBe("engine disk: back to ok — 300.0 GB of 1000.0 GB left to write (30%).");
    });

    test("the drive's own pressure is the reserve's: an engine disk with room is not cleared or told for it", async () => {
        const run = keeper({ [KEPT]: measured("ok", 600, { level: "critical", consumersAt: 1, owners: [] }, 200 * GB), [READ]: measured("ok", 600, { level: "critical" }, 200 * GB) });
        await run.round();
        await run.round();
        expect(run.calls).toEqual([KEPT, READ]);
        expect(run.lines).toEqual([]);
    });

    test("the clocks: clearing is due on a worse level and again at critical a quarter hour on; a measurement when short and old", () => {
        const state = newHostReserveState();
        expect(reliefDue(state, "ok", 0)).toBe(false);
        expect(reliefDue(state, "low", 0)).toBe(true);
        state.relieved = "critical";
        state.relievedAt = 0;
        expect(reliefDue(state, "critical", RELIEVE_AGAIN_MS - 1)).toBe(false);
        expect(reliefDue(state, "critical", RELIEVE_AGAIN_MS)).toBe(true);
        expect(measureDue(state, undefined, 0)).toBe(false);
        expect(measureDue(state, "short", 0)).toBe(true);
        state.measureTriedAt = 0;
        expect(measureDue(state, "short", MEASURE_RETRY_MS - 1)).toBe(false);
        state.consumersAt = MEASURE_RETRY_MS;
        expect(measureDue(state, "short", MEASURE_RETRY_MS + CONSUMERS_STALE_MS)).toBe(false);
        expect(measureDue(state, "short", MEASURE_RETRY_MS + CONSUMERS_STALE_MS + 1)).toBe(true);
        // For the sandboxes' shares alone, about once a day.
        expect(measureDue(state, "shares", MEASURE_RETRY_MS + SHARES_STALE_MS)).toBe(false);
        expect(measureDue(state, "shares", MEASURE_RETRY_MS + SHARES_STALE_MS + 1)).toBe(true);
    });
});
