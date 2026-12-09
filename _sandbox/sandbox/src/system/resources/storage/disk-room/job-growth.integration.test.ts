import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileGrowthBook, percentile, withObservation } from "./job-growth.js";

// What each kind of job grew the disk by: a high percentile of the last few runs, so one cheap run hides no heavy one.

test("a job is expected to grow by the 90th percentile of its recent runs", () => {
    expect(percentile([])).toBeUndefined();
    expect(percentile([7])).toBe(7);
    expect(percentile([5, 5, 5, 5, 5, 5, 5, 5, 81, 81])).toBe(81);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])).toBe(11);
});

test("keeps the last dozen of each kind and repo, the repos used longest ago going first", () => {
    let entries = withObservation([], "tree", "intentic", 1, 1);
    for (let at = 2; at <= 20; at += 1) {
        entries = withObservation(entries, "tree", "intentic", at, at);
    }
    entries = withObservation(entries, "checkout", "intentic", 9, 21);
    expect(entries.map((entry) => [entry.kind, entry.sizes.length])).toEqual([
        ["checkout", 1],
        ["tree", 12],
    ]);
    expect(entries[1]?.sizes[0]).toBe(9);
});

test("is kept on the history volume across daemons", async () => {
    const root = mkdtempSync(join(tmpdir(), "job-growth-"));
    await fileGrowthBook(root).record("checkout", "shinobi-society", 30);
    await fileGrowthBook(root).record("checkout", "shinobi-society", 40);
    expect(await fileGrowthBook(root).expected("checkout", "shinobi-society")).toBe(40);
    expect(await fileGrowthBook(root).expected("tree", "shinobi-society")).toBeUndefined();
});
