import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SandboxUsage } from "@intentic/api-contract/ingress";
import { type Delivery, reportUsage, type UsageReportDeps } from "./usage-report.js";
import { markTallyThrough, readUsageTally, tallyUsage } from "./usage-tally.js";

// When the daily usage summary goes, and when nothing goes: the owner's `productAnalytics` switch and the platform
// registration decide it, and a day the switch was seen off on is never sent, even once it is back on.

const DAY_MS = 24 * 3_600_000;
const NOW = Date.parse("2026-12-15T09:00:00Z");
const silent = { info: () => undefined, warn: () => undefined };

// A summary standing for whatever the day held: the reporter only carries it.
// SAFETY: reportUsage reads nothing of a summary but hands it to `deliver`, which here reads only its day.
const summaryOf = (day: string): SandboxUsage => ({ day }) as SandboxUsage;

interface Harness {
    readonly deps: UsageReportDeps;
    readonly sent: string[];
    readonly history: string;
    setAllowed: (allowed: boolean) => void;
    setRegistered: (registered: boolean) => void;
    setDelivery: (delivery: Delivery) => void;
    setNow: (now: number) => void;
    setNew: (fresh: boolean) => void;
}

const harness = (): Harness => {
    const history = mkdtempSync(join(tmpdir(), "product-usage-"));
    const sent: string[] = [];
    let allowed = true;
    let registered = true;
    let delivery: Delivery = "sent";
    let now = NOW;
    let fresh = false;
    return {
        history,
        sent,
        setAllowed: (value) => (allowed = value),
        setRegistered: (value) => (registered = value),
        setDelivery: (value) => (delivery = value),
        setNow: (value) => (now = value),
        setNew: (value) => (fresh = value),
        deps: {
            historyRoot: history,
            logger: silent,
            allowed: async () => allowed,
            registered: () => registered,
            isNew: async () => fresh,
            // A day with a count in it has something to say; any other day has nothing.
            assemble: async (day) => ((await readUsageTally(history)).days[day] === undefined ? undefined : summaryOf(day)),
            deliver: async (summary) => {
                if (delivery === "sent") {
                    sent.push(summary.day);
                }
                return delivery;
            },
            now: () => now,
        },
    };
};

// A count on each of the three days before NOW, with the reporter's first pass long done.
const withThreeDays = async (box: Harness): Promise<void> => {
    await markTallyThrough(box.history, "2026-12-10", NOW - 5 * DAY_MS);
    for (const back of [3, 2, 1]) {
        await tallyUsage(box.history, "hookSets.approved", NOW - back * DAY_MS);
    }
};

test("a sandbox new today sends its first day once that day is over", async () => {
    const box = harness();
    box.setNew(true);
    await reportUsage(box.deps);
    await tallyUsage(box.history, "hookSets.approved", NOW);
    await reportUsage(box.deps);
    expect(box.sent).toEqual([]);
    box.setNow(NOW + DAY_MS);
    await reportUsage(box.deps);
    expect(box.sent).toEqual(["2026-12-15"]);
});

test("a sandbox new today whose owner switches product analytics off that day never sends it", async () => {
    const box = harness();
    box.setNew(true);
    await reportUsage(box.deps);
    await tallyUsage(box.history, "hookSets.approved", NOW);
    box.setAllowed(false);
    await reportUsage(box.deps);
    box.setAllowed(true);
    box.setNow(NOW + DAY_MS);
    await reportUsage(box.deps);
    expect(box.sent).toEqual([]);
});

test("the first pass of a sandbox from before sends nothing: it starts the count from a whole day", async () => {
    const box = harness();
    await tallyUsage(box.history, "hookSets.approved", NOW - DAY_MS);
    await reportUsage(box.deps);
    expect(box.sent).toEqual([]);
    expect((await readUsageTally(box.history)).through).toBe("2026-12-15");
});

test("each finished day with something in it is sent once, oldest first, and today waits", async () => {
    const box = harness();
    await withThreeDays(box);
    await tallyUsage(box.history, "hookSets.approved", NOW);
    expect((await reportUsage(box.deps)).sent).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"]);
    expect((await reportUsage(box.deps)).sent).toEqual([]);
    expect(box.sent).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"]);
    expect((await readUsageTally(box.history)).through).toBe("2026-12-14");
});

test("with productAnalytics off nothing is sent, and the days it was off on are never sent later", async () => {
    const box = harness();
    await withThreeDays(box);
    await tallyUsage(box.history, "hookSets.approved", NOW);
    box.setAllowed(false);
    await reportUsage(box.deps);
    expect(box.sent).toEqual([]);
    // Today included: what was counted before the switch went off is dropped with the rest.
    expect(await readUsageTally(box.history)).toEqual({ through: "2026-12-15", days: {} });

    // Back on the next day: that day goes, the ones it was off on do not.
    box.setAllowed(true);
    box.setNow(NOW + DAY_MS);
    await tallyUsage(box.history, "hookSets.approved", NOW + DAY_MS);
    await reportUsage(box.deps);
    expect(box.sent).toEqual([]);
    box.setNow(NOW + 2 * DAY_MS);
    await reportUsage(box.deps);
    expect(box.sent).toEqual(["2026-12-16"]);
});

test("a sandbox with no platform registration sends nothing, and keeps its days for when it has one", async () => {
    const box = harness();
    await withThreeDays(box);
    box.setRegistered(false);
    await reportUsage(box.deps);
    expect(box.sent).toEqual([]);
    expect((await readUsageTally(box.history)).through).toBe("2026-12-10");
    box.setRegistered(true);
    await reportUsage(box.deps);
    expect(box.sent).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"]);
});

test("a platform it cannot reach is asked again; one that refuses a day drops it", async () => {
    const box = harness();
    await withThreeDays(box);
    box.setDelivery("retry");
    await reportUsage(box.deps);
    // The empty day before it had nothing to send and is dealt with; the first day with counts waits.
    expect((await readUsageTally(box.history)).through).toBe("2026-12-11");
    box.setDelivery("dropped");
    await reportUsage(box.deps);
    expect(box.sent).toEqual([]);
    expect((await readUsageTally(box.history)).through).toBe("2026-12-14");
});
