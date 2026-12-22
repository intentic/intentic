import { DISK_SHARE_STALE_MS, diskShareOf, type HostReserve } from "./host-reserve.js";

const GB = 1_000_000_000;
const NOW = 1_000 * DISK_SHARE_STALE_MS;

const reserve = (over: Partial<HostReserve> = {}): HostReserve => ({
    v: 1,
    at: NOW,
    drive: "C:\\",
    driveTotalBytes: 2000 * GB,
    driveFreeBytes: 200 * GB,
    reserveBytes: 200 * GB,
    roomBytes: 0,
    rejected: [],
    diskTotalBytes: 1000 * GB,
    sandboxes: [
        { slug: "sandbox-big", bytes: 346 * GB },
        { slug: "sandbox-mid", bytes: 200 * GB },
        { slug: "sandbox-small", bytes: 16 * GB },
        { slug: "runner-omen", bytes: 10 * GB },
    ],
    measuredAt: NOW,
    ...over,
});

describe("diskShareOf", () => {
    test("the share is equal, and says who is over it and whether someone else is", () => {
        // 85% of 1 TB between four.
        const shareBytes = 212.5 * GB;
        expect(diskShareOf(reserve(), "sandbox-big", NOW)).toEqual({ bytes: 346 * GB, shareBytes, over: true, othersOver: false });
        expect(diskShareOf(reserve(), "sandbox-small", NOW)).toEqual({ bytes: 16 * GB, shareBytes, over: false, othersOver: true });
    });

    test("no share where the host measured nothing, measured too long ago, or does not name this sandbox", () => {
        expect(diskShareOf(reserve({ sandboxes: undefined }), "sandbox-big", NOW)).toBeUndefined();
        expect(diskShareOf(reserve({ diskTotalBytes: undefined }), "sandbox-big", NOW)).toBeUndefined();
        expect(diskShareOf(reserve({ measuredAt: NOW - DISK_SHARE_STALE_MS - 1 }), "sandbox-big", NOW)).toBeUndefined();
        expect(diskShareOf(reserve(), "sandbox-elsewhere", NOW)).toBeUndefined();
    });
});
