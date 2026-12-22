import type { StorageReport } from "@intentic/sandbox-contract/schemas/metrics";
import { unstubbed } from "@intentic/testing";
import { DAY_MS, HOUR_MS } from "../../../chore-clock.js";
import type { DiskStorage } from "../disk-storage.js";
import { storageScanChore } from "./storage-scan-chore.js";

const NOW = 1_800_000_000_000;

const over = (finishedAt: number | undefined) => {
    const asked: unknown[] = [];
    const report: StorageReport = {
        scanning: false,
        ...(finishedAt === undefined ? {} : { scan: { startedAt: finishedAt, finishedAt, outcome: "complete" as const, categories: [], unreadable: 0 } }),
    };
    const storage = unstubbed<DiskStorage>("storage", {
        report: async () => report,
        scan: async (how) => {
            asked.push(how);
            return report;
        },
    });
    return { asked, chore: storageScanChore({ storage: () => storage, now: () => NOW, upMs: () => 2 * HOUR_MS }) };
};

test("a disk nobody measured for a week is measured gently; one somebody scanned since is left", async () => {
    for (const finishedAt of [undefined, NOW - 7 * DAY_MS]) {
        const { asked, chore } = over(finishedAt);
        await chore.run();
        expect(asked).toEqual([{ gentle: true }]);
    }
    const { asked, chore } = over(NOW - 7 * DAY_MS + 1);
    await chore.run();
    expect(asked).toEqual([]);
});

test("it waits out a start's first hour, and for the routes that own the service", () => {
    const storage = () => unstubbed<DiskStorage>("storage", {});
    expect(storageScanChore({ storage, upMs: () => HOUR_MS }).when?.()).toBe(false);
    expect(storageScanChore({ storage, upMs: () => HOUR_MS + 1 }).when?.()).toBe(true);
    expect(storageScanChore({ storage: () => undefined, upMs: () => 2 * HOUR_MS }).when?.()).toBe(false);
});
