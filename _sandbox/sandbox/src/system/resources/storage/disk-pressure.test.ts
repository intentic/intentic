import type { DiskPressure } from "@intentic/sandbox-contract/schemas/metrics";
import { createDiskPressureWatch, type DiskPressureDeps, LOW_BELOW, pressureLevel, REAP_BELOW } from "./disk-pressure.js";
import { OVER_SHARE_BELOW, reapBelowFor } from "./disk-room/disk-share.js";
import type { HistorySpace } from "./checkout-space.js";

const TOTAL = 1000;

test("the level is read off the volume's free fraction, at each boundary", () => {
    const level = (free: number, reapBelow?: number) => pressureLevel({ freeBytes: free, totalBytes: TOTAL }, reapBelow);
    expect([150, 149, 100, 99, 50, 49].map((free) => level(free))).toEqual(["ok", "reaping", "reaping", "low", "low", "critical"]);
    // The settings' threshold moves where reaping starts, never where the owner is told.
    expect([level(249, 0.25), level(250, 0.25), level(99, 0.05), level(120, 0.05)]).toEqual(["reaping", "ok", "low", "ok"]);
    // A volume that would not say its size is not known to be full.
    expect(pressureLevel({ freeBytes: 0, totalBytes: 0 })).toBe("ok");
});

test("who starts cleaning first follows from each sandbox's share, and nothing measured is the ordinary line", () => {
    expect(reapBelowFor({ over: true, othersOver: true })).toBe(OVER_SHARE_BELOW);
    expect(reapBelowFor({ over: true, othersOver: false })).toBe(OVER_SHARE_BELOW);
    expect(reapBelowFor({ over: false, othersOver: true })).toBe(LOW_BELOW);
    expect(reapBelowFor({ over: false, othersOver: false })).toBe(REAP_BELOW);
    expect(reapBelowFor(undefined)).toBe(REAP_BELOW);
});

// A disk whose free space the test sets, whose reap frees nothing unless told, and a record of every word to the owner.
const diskWith = (free: number, over: Partial<DiskPressureDeps> = {}, limit: Partial<HistorySpace> = {}) => {
    const disk = { free };
    const told: { level: string; state: DiskPressure }[] = [];
    let changes = 0;
    const watch = createDiskPressureWatch({
        read: async () => ({ freeBytes: disk.free, totalBytes: TOTAL, ...limit }),
        reap: async () => 0,
        lastScan: async () => undefined,
        tell: async (level, state) => void told.push({ level, state }),
        changed: () => void (changes += 1),
        logger: { info: () => {}, warn: () => {} },
        now: () => 42,
        ...over,
    });
    const readings = async (...frees: readonly number[]): Promise<void> => {
        for (const next of frees) {
            disk.free = next;
            await watch.tick();
        }
    };
    return { disk, watch, told, readings, changes: () => changes };
};

test("a limiting Windows drive is carried into the state and into what the owner is told", async () => {
    const limitedBy = { drive: "C:\\", driveFreeBytes: 18_500_000_000 };
    const { watch, told } = diskWith(40, {}, { limitedBy });
    await watch.tick();
    expect(watch.state().limitedBy).toEqual(limitedBy);
    expect(told[0]?.state.limitedBy).toEqual(limitedBy);
});

test("it reaps until the disk is back over the threshold read that tick, and says what came back and what holds the most", async () => {
    const category = (id: "checkouts" | "buildOutputs" | "logs" | "workspace", bytes: number) => ({ id, cleanability: "none" as const, bytes, files: 1, items: [] });
    const enoughAnswers: boolean[] = [];
    const run = diskWith(200, {
        reapBelow: async () => 0.25,
        reap: async (enough) => {
            run.disk.free += 60;
            enoughAnswers.push(await enough());
            return 2;
        },
        lastScan: async () => ({
            startedAt: 0,
            finishedAt: 0,
            outcome: "complete",
            unreadable: 0,
            categories: [category("checkouts", 50), category("buildOutputs", 400), category("logs", 5), category("workspace", 90)],
        }),
    });
    await run.watch.tick();
    expect(enoughAnswers).toEqual([true]);
    expect(run.watch.state()).toEqual({
        level: "ok",
        freeBytes: 260,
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

// A sandbox under its share waits for LOW_BELOW while a bigger one cleans (disk-share.ts); once it does start, it goes on to
// the ordinary line, or it would stop at 10.1%, be back within the minute and tell the owner again each time.
test("a threshold under the ordinary one only delays the start: the watch then frees up to 15%", async () => {
    let reaps = 0;
    const run = diskWith(120, {
        reapBelow: async () => LOW_BELOW,
        reap: async (enough) => {
            reaps += 1;
            while (run.disk.free < 140 && !(await enough())) {
                run.disk.free += 10;
            }
            return 1;
        },
    });
    await run.watch.tick();
    expect(reaps).toBe(0);
    await run.readings(90);
    // Past the 10% it started at, and still short of 15%.
    expect({ reaps, free: run.disk.free, level: run.watch.state().level }).toEqual({ reaps: 1, free: 140, level: "reaping" });
    expect(run.told).toEqual([]);
});

test("the owner hears of 10% and of 5% once each, and again only once the disk was back over 15%, whatever line it starts at", async () => {
    const run = diskWith(TOTAL);
    await run.readings(90, 95, 80, 40, 45, 200, 90);
    expect(run.told.map(({ level }) => level)).toEqual(["low", "critical", "low"]);
    // ok → low → critical → ok → low: four moves of the level, each pushed once.
    expect(run.changes()).toBe(4);

    const delayed = diskWith(TOTAL, { reapBelow: async () => LOW_BELOW });
    await delayed.readings(90, 105, 90, 160, 90);
    expect(delayed.told.map(({ level }) => level)).toEqual(["low", "low"]);
});

// Checkouts' build output first; then each relief in order, only while the disk is still short, and none after it has room.
test("still short after the checkouts, it takes the reliefs in order, a broken one costing only itself, and stops once there is room", async () => {
    const asked: string[] = [];
    const relief = (name: string, frees: number) => ({
        name,
        free: async () => {
            asked.push(name);
            if (frees === 0) {
                throw new Error("EIO");
            }
            run.disk.free += frees;
            return 3;
        },
    });
    const run = diskWith(50, {
        reap: async () => {
            run.disk.free += 20;
            return 1;
        },
        reliefs: [relief("broken", 0), relief("incremental", 100), relief("leftovers", 500)],
    });
    await run.watch.tick();
    expect(asked).toEqual(["broken", "incremental"]);
    expect(run.watch.state()).toMatchObject({ level: "ok", freeBytes: 170, reaped: { bytes: 20, checkouts: 1 } });
});
