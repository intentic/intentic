import { createDownloadTracker, type DownloadRecord } from "./download-tracker.js";

/* A profile's download list: how often its windows are told while bytes arrive, and its order. */

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;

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
    file: `/downloads/${id}.bin`,
    failure: undefined,
    ...change,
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
