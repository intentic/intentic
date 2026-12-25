import { type RetainedSnapshot, type RetentionPolicy, snapshotsToKeep } from "./retention.js";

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
        expect(snapshotsToKeep(snapshots, NOW, ROOMY)).toEqual(["s001", "s002", "s003", "s006", "s008"]);
    });

    test("the size cap drops the oldest kept first and never the newest, a file several snapshots share counted once", () => {
        const snapshots = [at(1, MINUTE, 400), at(2, 2 * MINUTE, 400), at(3, 3 * MINUTE, 400)];
        expect(snapshotsToKeep(snapshots, NOW, { ...ROOMY, maxBytes: 900 })).toEqual(["s001", "s002"]);
        expect(snapshotsToKeep(snapshots, NOW, { ...ROOMY, maxBytes: 100 })).toEqual(["s001"]);
        const shared = [{ ino: 99, size: 1000 }];
        expect(snapshotsToKeep([at(1, MINUTE, 10, shared), at(2, 2 * MINUTE, 10, shared)], NOW, { ...ROOMY, maxBytes: 1100 })).toEqual(["s001", "s002"]);
    });

    test("nothing to keep is no error, and a lone snapshot stays whatever its age", () => {
        expect(snapshotsToKeep([], NOW, ROOMY)).toEqual([]);
        expect(snapshotsToKeep([at(1, 30 * DAY)], NOW, ROOMY)).toEqual(["s001"]);
    });
});
