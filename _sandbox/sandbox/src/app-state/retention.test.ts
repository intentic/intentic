import { planRetention, type RetainedSnapshot, type RetentionPolicy, uniqueBytes } from "./retention.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-07T12:00:00Z");
const ROOMY: RetentionPolicy = { recent: 3, hourlyHours: 24, dailyDays: 7, maxBytes: 1024 ** 3 };

// A snapshot `ago` before NOW holding one file of its own (inode = its index) of `size` bytes.
const at = (index: number, ago: number, size = 10, shared: readonly { ino: number; size: number }[] = []): RetainedSnapshot => ({
    id: `s${String(index).padStart(3, "0")}`,
    takenAt: NOW - ago,
    files: [{ ino: index, size }, ...shared],
});

describe("app-state retention", () => {
    test("keeps the newest few, then one per hour for a day and one per day for a week", () => {
        const snapshots = [
            // Five within the last hour: the newest three by count, the hour's newest is one of them.
            at(1, 1 * MINUTE),
            at(2, 2 * MINUTE),
            at(3, 3 * MINUTE),
            at(4, 4 * MINUTE),
            at(5, 5 * MINUTE),
            // Two in one earlier hour: only the newer stays.
            at(6, 5 * HOUR + 10 * MINUTE),
            at(7, 5 * HOUR + 20 * MINUTE),
            // Two on one day three days back: only the newer stays.
            at(8, 3 * DAY),
            at(9, 3 * DAY + HOUR),
            // Past the week: gone.
            at(10, 9 * DAY),
        ];
        const plan = planRetention(snapshots, NOW, ROOMY);
        expect(plan.keep).toEqual(["s001", "s002", "s003", "s006", "s008"]);
        expect(plan.drop.toSorted()).toEqual(["s004", "s005", "s007", "s009", "s010"]);
    });

    test("the size cap drops the oldest kept first and never the newest", () => {
        const snapshots = [at(1, MINUTE, 400), at(2, 2 * MINUTE, 400), at(3, 3 * MINUTE, 400)];
        expect(planRetention(snapshots, NOW, { ...ROOMY, maxBytes: 900 })).toMatchObject({ keep: ["s001", "s002"], drop: ["s003"], bytes: 800 });
        expect(planRetention(snapshots, NOW, { ...ROOMY, maxBytes: 100 })).toMatchObject({ keep: ["s001"], drop: ["s002", "s003"], bytes: 400 });
    });

    test("a file shared by hard links counts once", () => {
        const shared = [{ ino: 99, size: 1000 }];
        const snapshots = [at(1, MINUTE, 10, shared), at(2, 2 * MINUTE, 10, shared)];
        expect(uniqueBytes(snapshots)).toBe(1020);
        // Both fit under 1100 because the shared file is counted once, not twice.
        expect(planRetention(snapshots, NOW, { ...ROOMY, maxBytes: 1100 }).keep).toEqual(["s001", "s002"]);
    });

    test("nothing to keep is no error, and a lone snapshot stays whatever its size", () => {
        expect(planRetention([], NOW, ROOMY)).toEqual({ keep: [], drop: [], bytes: 0 });
        expect(planRetention([at(1, 30 * DAY, 5000)], NOW, { ...ROOMY, maxBytes: 1 }).keep).toEqual(["s001"]);
    });
});
