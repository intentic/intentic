import type { DiskPressure } from "@intentic/sandbox-contract/schemas/metrics";
import { ASK_AGAIN_MS, createDiskPressureWatch, type DiskPressureDeps, LOW_BELOW, pressureLevel, REAP_BELOW } from "./disk-pressure.js";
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

// A disk that stays short for days with nothing left to take (2026-12-26): each relief's search of its whole tree was run
// again every minute, and kept the daemon's one thread busy half the time.
describe("a relief that found nothing", () => {
    const MINUTE = 60_000;
    // A watch over reliefs that answer as told, on a clock and a disk the test moves; `asked` holds who was asked since it was last read.
    const resting = (answers: Record<string, () => number | undefined>, over: Partial<DiskPressureDeps> = {}) => {
        const clock = { now: 0 };
        let asked: string[] = [];
        const reliefs = Object.entries(answers).map(([name, answer]) => ({
            name,
            free: async () => {
                asked.push(name);
                return answer();
            },
        }));
        const run = diskWith(120, { now: () => clock.now, reliefs, ...over });
        // One look a minute later, with this much free.
        const look = async (free: number, afterMs = MINUTE): Promise<string[]> => {
            asked = [];
            clock.now += afterMs;
            await run.readings(free);
            return asked;
        };
        return { ...run, look };
    };

    test("is left alone while the disk stays as it was, and asked again after a quarter of an hour", async () => {
        const { look, told } = resting({ clones: () => 0 });
        expect(await look(120)).toEqual(["clones"]);
        for (const free of [120, 119, 121, 118, 120]) {
            expect(await look(free)).toEqual([]);
        }
        expect(await look(120, ASK_AGAIN_MS)).toEqual(["clones"]);
        expect(await look(120)).toEqual([]);
        expect(told).toEqual([]);
    });

    test("is asked at the very next look once the level got worse, and the owner told the same minute", async () => {
        const { look, told } = resting({ clones: () => 0 });
        await look(101);
        expect(await look(99)).toEqual(["clones"]);
        expect(told.map(({ level }) => level)).toEqual(["low"]);
        // Hovering about the line is not getting worse again.
        expect([await look(101), await look(99)]).toEqual([[], []]);
        expect(await look(49)).toEqual(["clones"]);
        expect(told.map(({ level }) => level)).toEqual(["low", "critical"]);
    });

    test("is asked at the very next look once free space fell by a twentieth, slowly or from a height it had come back to", async () => {
        const { look } = resting({ clones: () => 0 });
        await look(120);
        expect([await look(118), await look(116), await look(115)]).toEqual([[], [], []]);
        expect(await look(114)).toEqual(["clones"]);
        // Each empty look is measured from anew: a disk filling fast is searched as fast.
        expect([await look(108), await look(102)]).toEqual([["clones"], ["clones"]]);
        // Room came back, and went again within the quarter hour.
        expect([await look(200), await look(140)]).toEqual([[], ["clones"]]);
    });

    test("rests by itself: one that took something, or could not look, is asked every minute", async () => {
        const { look } = resting({ clones: () => 0, building: () => undefined, caches: () => 2 });
        expect(await look(120)).toEqual(["clones", "building", "caches"]);
        expect(await look(120)).toEqual(["building", "caches"]);
        expect(await look(120)).toEqual(["building", "caches"]);
    });

    test("rests when it failed too, and costs the ones after it nothing", async () => {
        const warned: unknown[] = [];
        const { look } = resting(
            {
                broken: () => {
                    throw new Error("EIO");
                },
                leftovers: () => 1,
            },
            { logger: { info: () => {}, warn: (fields: unknown) => void warned.push(fields) } },
        );
        expect(await look(120)).toEqual(["broken", "leftovers"]);
        expect(await look(120)).toEqual(["leftovers"]);
        expect(warned).toEqual([{ err: new Error("EIO"), relief: "broken" }]);
        expect(await look(110)).toEqual(["broken", "leftovers"]);
    });

    test("is not one that stopped because the disk had room by then", async () => {
        let asked = 0;
        const run = diskWith(120, {
            reliefs: [
                {
                    name: "leftovers",
                    free: async (enough) => {
                        asked += 1;
                        // Something else gave the disk room between the reading and this look, and took it again after.
                        run.disk.free = 200;
                        return (await enough()) ? 0 : 1;
                    },
                },
            ],
        });
        await run.readings(120, 120);
        expect(asked).toBe(2);
    });
});

test("settled checkouts' build output failing to go stops neither the reliefs nor the word to the owner", async () => {
    let asked = 0;
    const run = diskWith(90, {
        reap: async () => {
            throw new Error("EIO");
        },
        reliefs: [{ name: "leftovers", free: async () => (asked += 1) }],
    });
    await run.watch.tick();
    expect(asked).toBe(1);
    expect(run.told.map(({ level }) => level)).toEqual(["low"]);
});
