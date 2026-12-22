import type { DiskPressure } from "@intentic/sandbox-contract/schemas/metrics";
import { createDiskPressureWatch, type DiskPressureDeps, LOW_BELOW, pressureLevel, REAP_BELOW } from "./disk-pressure.js";
import { OVER_SHARE_BELOW, reapBelowFor } from "./disk-room/disk-share.js";
import type { HistorySpace } from "./checkout-space.js";

const TOTAL = 1000;
const at = (free: number): HistorySpace => ({ freeBytes: free, totalBytes: TOTAL });

test("the level is read off the volume's free fraction, at each boundary", () => {
    expect(pressureLevel(at(150))).toBe("ok");
    expect(pressureLevel(at(149))).toBe("reaping");
    expect(pressureLevel(at(100))).toBe("reaping");
    expect(pressureLevel(at(99))).toBe("low");
    expect(pressureLevel(at(50))).toBe("low");
    expect(pressureLevel(at(49))).toBe("critical");
    // A volume that would not say its size is not known to be full.
    expect(pressureLevel({ freeBytes: 0, totalBytes: 0 })).toBe("ok");
});

test("the settings' reaping threshold moves where reaping starts, never where the owner is told", () => {
    expect(pressureLevel(at(249), 0.25)).toBe("reaping");
    expect(pressureLevel(at(250), 0.25)).toBe("ok");
    // Under the warning line it is low whatever the threshold says, and so reaped too.
    expect(pressureLevel(at(99), 0.05)).toBe("low");
    expect(pressureLevel(at(120), 0.05)).toBe("ok");
});

test("the marta host-limited history volume is critical", () => {
    expect(pressureLevel({ freeBytes: 18_500_000_000, totalBytes: 394_500_000_000 })).toBe("critical");
});

test("the watch carries a limiting Windows drive into its state and tells the owner", async () => {
    const limitedBy = { drive: "C:\\", driveFreeBytes: 18_500_000_000 };
    const told: DiskPressure[] = [];
    const watch = createDiskPressureWatch({
        read: async () => ({ freeBytes: 18_500_000_000, totalBytes: 394_500_000_000, limitedBy }),
        reap: async () => 0,
        lastScan: async () => undefined,
        tell: async (_level, state) => void told.push(state),
        changed: () => {},
        logger: { info: () => {}, warn: () => {} },
        now: () => 42,
    });

    await watch.tick();

    expect(watch.state().limitedBy).toEqual(limitedBy);
    expect(told[0]?.limitedBy).toEqual(limitedBy);
});

test("a watch reads its threshold each tick and reaps until the disk is back over it", async () => {
    let enoughAnswers: boolean[] = [];
    let space = 200;
    const watch = createDiskPressureWatch({
        read: async () => at(space),
        reapBelow: async () => 0.25,
        reap: async (enough) => {
            space += 60;
            enoughAnswers = [await enough()];
            return 1;
        },
        lastScan: async () => undefined,
        tell: async () => {},
        changed: () => {},
        logger: { info: () => {}, warn: () => {} },
        now: () => 42,
    });
    await watch.tick();
    expect(enoughAnswers).toEqual([true]);
    expect(watch.state()).toMatchObject({ level: "ok", freeBytes: 260, reaped: { bytes: 60, checkouts: 1, at: 42 } });
});

// A sandbox under its share waits for LOW_BELOW while a bigger one cleans (disk-share.ts); once it does start, it goes on to
// the ordinary line, or it would stop at 10.1%, be back within the minute and tell the owner again each time.
test("a threshold under the ordinary one only delays the start: the watch then frees up to 15% and tells the owner once", async () => {
    let space = 120;
    const told: string[] = [];
    let reaps = 0;
    const watch = createDiskPressureWatch({
        read: async () => at(space),
        reapBelow: async () => LOW_BELOW,
        reap: async (enough) => {
            reaps += 1;
            while (space < 140 && !(await enough())) {
                space += 10;
            }
            return 1;
        },
        lastScan: async () => undefined,
        tell: async (level) => void told.push(level),
        changed: () => {},
        logger: { info: () => {}, warn: () => {} },
        now: () => 42,
    });
    await watch.tick();
    expect({ reaps, level: watch.state().level }).toEqual({ reaps: 0, level: "ok" });
    space = 90;
    await watch.tick();
    // Past the 10% it started at, and still short of 15%.
    expect({ reaps, space, level: watch.state().level }).toEqual({ reaps: 1, space: 140, level: "reaping" });
    expect(told).toEqual([]);
});

test("the owner is told again only once the disk was back over 15%, whatever line this sandbox starts at", async () => {
    let space = 90;
    const told: string[] = [];
    const watch = createDiskPressureWatch({
        read: async () => at(space),
        reapBelow: async () => LOW_BELOW,
        reap: async () => 0,
        lastScan: async () => undefined,
        tell: async (level) => void told.push(level),
        changed: () => {},
        logger: { info: () => {}, warn: () => {} },
        now: () => 42,
    });
    for (space of [90, 105, 90, 160, 90]) {
        await watch.tick();
    }
    expect(told).toEqual(["low", "low"]);
});

test("who starts cleaning first follows from each sandbox's share, and nothing measured is the ordinary line", () => {
    expect(reapBelowFor({ over: true, othersOver: true })).toBe(OVER_SHARE_BELOW);
    expect(reapBelowFor({ over: true, othersOver: false })).toBe(OVER_SHARE_BELOW);
    expect(reapBelowFor({ over: false, othersOver: true })).toBe(LOW_BELOW);
    expect(reapBelowFor({ over: false, othersOver: false })).toBe(REAP_BELOW);
    expect(reapBelowFor(undefined)).toBe(REAP_BELOW);
});

// Checkouts' build output first; then each relief in order, only while the disk is still short, and none after it has room.
test("still short after the checkouts, it takes the reliefs in order and stops at the first that makes room", async () => {
    let space = 50;
    const asked: string[] = [];
    const relief = (name: string, frees: number) => ({
        name,
        free: async (enough: () => Promise<boolean>) => {
            asked.push(name);
            space += frees;
            await enough();
            return frees > 0 ? 3 : 0;
        },
    });
    const watch = createDiskPressureWatch({
        read: async () => at(space),
        reap: async () => {
            space += 20;
            return 1;
        },
        reliefs: [relief("nothing", 0), relief("incremental", 100), relief("leftovers", 500)],
        lastScan: async () => undefined,
        tell: async () => {},
        changed: () => {},
        logger: { info: () => {}, warn: () => {} },
        now: () => 42,
    });
    await watch.tick();
    expect(asked).toEqual(["nothing", "incremental"]);
    expect(watch.state()).toMatchObject({ level: "ok", freeBytes: 170, reaped: { bytes: 20, checkouts: 1 } });
});

test("a relief that throws costs only itself", async () => {
    let space = 50;
    const watch = createDiskPressureWatch({
        read: async () => at(space),
        reap: async () => 0,
        reliefs: [
            { name: "broken", free: async () => { throw new Error("EIO"); } },
            {
                name: "works",
                free: async () => {
                    space += 200;
                    return 1;
                },
            },
        ],
        lastScan: async () => undefined,
        tell: async () => {},
        changed: () => {},
        logger: { info: () => {}, warn: () => {} },
        now: () => 42,
    });
    await watch.tick();
    expect(watch.state()).toMatchObject({ level: "ok", freeBytes: 250 });
});

// A disk whose free space the test sets, a reap that frees what the test says, and a record of every word to the owner.
const harness = (free: number[], reaps: number[] = []) => {
    let space = free[0] ?? TOTAL;
    let reading = 0;
    const told: { level: string; state: DiskPressure }[] = [];
    let changed = 0;
    const deps: DiskPressureDeps = {
        read: async () => at(space),
        reap: async (enough) => {
            const freed = reaps.shift() ?? 0;
            space += freed;
            await enough();
            return freed > 0 ? 2 : 0;
        },
        lastScan: async () => ({
            startedAt: 0,
            finishedAt: 0,
            outcome: "complete",
            unreadable: 0,
            categories: [
                { id: "checkouts", cleanability: "none", bytes: 50, files: 1, items: [] },
                { id: "buildOutputs", cleanability: "safe", bytes: 400, files: 1, items: [] },
                { id: "logs", cleanability: "safe", bytes: 5, files: 1, items: [] },
                { id: "workspace", cleanability: "none", bytes: 90, files: 1, items: [] },
            ],
        }),
        tell: async (level, state) => void told.push({ level, state }),
        changed: () => void (changed += 1),
        logger: { info: () => {}, warn: () => {} },
        now: () => 42,
    };
    const watch = createDiskPressureWatch(deps);
    const step = async (): Promise<void> => {
        reading += 1;
        space = free[reading - 1] ?? space;
        await watch.tick();
    };
    return { watch, told, step, changes: () => changed };
};

test("short of 15% it reaps, and says what came back and what holds the most", async () => {
    const run = harness([120], [60]);
    await run.step();
    expect(run.watch.state()).toEqual({
        level: "ok",
        freeBytes: 180,
        totalBytes: TOTAL,
        measuredAt: 42,
        reaped: { bytes: 60, checkouts: 2, at: 42 },
        using: [
            { id: "buildOutputs", bytes: 400 },
            { id: "workspace", bytes: 90 },
            { id: "checkouts", bytes: 50 },
        ],
    });
    expect(run.told).toEqual([]);
});

test("the owner hears of 10% and of 5% once each, and again only after the disk had room", async () => {
    const run = harness([90, 95, 80, 40, 45, 200, 90]);
    for (let step = 0; step < 7; step += 1) {
        await run.step();
    }
    expect(run.told.map(({ level }) => level)).toEqual(["low", "critical", "low"]);
    expect(run.told[1]?.state).toMatchObject({ level: "critical", freeBytes: 40 });
    // ok → low → critical → ok → low: four moves of the level, each pushed once.
    expect(run.changes()).toBe(4);
});
