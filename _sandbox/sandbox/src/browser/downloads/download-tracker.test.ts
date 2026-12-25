import { createDownloadTracker, type DownloadRecord, expiredDownloads } from "./download-tracker.js";

/* A profile's download list and the policy that keeps it bounded: what goes by age, by count and by bytes, that one
   still arriving never goes, and how often its windows are told while bytes arrive. */

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;
const POLICY = { maxAgeMs: 10 * HOUR, maxBytes: 1000, maxCount: 3 };

const record = (id: string, change: Partial<DownloadRecord> = {}): DownloadRecord => ({
    id,
    profile: "_own",
    name: `${id}.bin`,
    url: `https://example.com/${id}`,
    state: "done",
    receivedBytes: 100,
    totalBytes: 100,
    startedAt: NOW - HOUR,
    finishedAt: NOW - HOUR,
    file: `/downloads/${id}/${id}.bin`,
    ...change,
});

test.each([
    ["past the age, though not one exactly at it", [record("at", { finishedAt: NOW - 10 * HOUR }), record("past", { finishedAt: NOW - 10 * HOUR - 1 })], ["past"]],
    ["past the count, the oldest first", ["a", "b", "c", "d", "e"].map((id, at) => record(id, { finishedAt: NOW - at * HOUR })), ["d", "e"]],
    [
        "past the bytes, the oldest first, though not at exactly the cap",
        [record("old", { receivedBytes: 1, finishedAt: NOW - 2 * HOUR }), record("new", { receivedBytes: 600, finishedAt: NOW }), record("mid", { receivedBytes: 400 })],
        ["old"],
    ],
    [
        "never while still arriving, whose bytes do not count",
        [record("arriving", { state: "progress", receivedBytes: 5000, finishedAt: undefined, startedAt: NOW - 100 * HOUR }), record("kept", { receivedBytes: 900 })],
        [],
    ],
    [
        "with a failed one counted against the number and not the bytes",
        [
            record("failed", { state: "failed", receivedBytes: 999, finishedAt: NOW }),
            record("canceled", { state: "canceled", receivedBytes: 999, finishedAt: NOW - 1 }),
            record("done", { receivedBytes: 1000, finishedAt: NOW - 2 }),
            record("fourth", { receivedBytes: 0, finishedAt: NOW - 3 }),
        ],
        ["fourth"],
    ],
])("the policy drops a download %s", (_case, list, gone) => {
    expect(expiredDownloads(list, NOW, POLICY).map((one) => one.id)).toEqual(gone);
});

test("a new download, a finish and a removal are told at once; progress at most once per window", () => {
    jest.useFakeTimers();
    try {
        const told: string[] = [];
        const tracker = createDownloadTracker((profile) => told.push(profile), 250);
        tracker.add(record("big", { state: "progress", receivedBytes: 0 }));
        expect(told).toEqual(["_own"]);
        for (let step = 1; step <= 10; step += 1) {
            tracker.update("big", (entry) => {
                entry.receivedBytes = step * 10;
            });
        }
        // Ten progress events inside the window since the add: none told yet, one queued.
        expect(told).toHaveLength(1);
        jest.advanceTimersByTime(250);
        expect(told).toHaveLength(2);
        tracker.update("big", (entry) => {
            entry.state = "done";
        });
        expect(told).toHaveLength(3);
        tracker.remove("big");
        expect(told).toHaveLength(4);
    } finally {
        jest.useRealTimers();
    }
});
