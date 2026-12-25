import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SandboxUsage } from "@intentic/api-contract/ingress";
import { type Delivery, reportUsage } from "./usage-report.js";
import { markTallyThrough, readUsageTally, tallyUsage } from "./usage-tally.js";

// When the daily usage summary goes, and when nothing goes: the owner's `productAnalytics` switch and the platform
// registration decide it, and a day the switch was seen off on is never sent, even once it is back on.

const DAY_MS = 24 * 3_600_000;
const NOW = Date.parse("2026-12-15T09:00:00Z");

// A summary standing for whatever the day held: the reporter only carries it.
// SAFETY: reportUsage reads nothing of a summary but hands it to `deliver`, which here reads only its day.
const summaryOf = (day: string): SandboxUsage => ({ day }) as SandboxUsage;

const harness = () => {
    const history = mkdtempSync(join(tmpdir(), "product-usage-"));
    const sent: string[] = [];
    const state = { allowed: true, registered: true, delivery: "sent" as Delivery, now: NOW, fresh: false };
    const pass = (): Promise<void> =>
        reportUsage({
            historyRoot: history,
            allowed: async () => state.allowed,
            registered: () => state.registered,
            isNew: async () => state.fresh,
            // A day with a count in it has something to say; any other day has nothing.
            assemble: async (day) => ((await readUsageTally(history)).days[day] === undefined ? undefined : summaryOf(day)),
            deliver: async (summary) => {
                if (state.delivery === "sent") {
                    sent.push(summary.day);
                }
                return state.delivery;
            },
            now: () => state.now,
        });
    return { history, sent, state, pass, count: (at: number) => tallyUsage(history, "hookSets.approved", at) };
};

// A count on each of the three days before NOW, with the reporter's first pass long done.
const withThreeDays = async (box: ReturnType<typeof harness>): Promise<void> => {
    await markTallyThrough(box.history, "2026-12-10", NOW - 5 * DAY_MS);
    for (const back of [3, 2, 1]) {
        await box.count(NOW - back * DAY_MS);
    }
};

test("a sandbox new today sends its first day once that day is over", async () => {
    const box = harness();
    box.state.fresh = true;
    await box.pass();
    await box.count(NOW);
    await box.pass();
    expect(box.sent).toEqual([]);
    box.state.now = NOW + DAY_MS;
    await box.pass();
    expect(box.sent).toEqual(["2026-12-15"]);
});

test("the first pass of a sandbox from before sends nothing: it starts the count from a whole day", async () => {
    const box = harness();
    await box.count(NOW - DAY_MS);
    await box.pass();
    expect(box.sent).toEqual([]);
    expect((await readUsageTally(box.history)).through).toBe("2026-12-15");
});

test("each finished day with something in it is sent once, oldest first, and today waits", async () => {
    const box = harness();
    await withThreeDays(box);
    await box.count(NOW);
    await box.pass();
    await box.pass();
    expect(box.sent).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"]);
    expect((await readUsageTally(box.history)).through).toBe("2026-12-14");
});

test("with productAnalytics off nothing is sent, and the days it was off on are never sent later", async () => {
    const box = harness();
    await withThreeDays(box);
    await box.count(NOW);
    box.state.allowed = false;
    await box.pass();
    expect(box.sent).toEqual([]);
    // Today included: what was counted before the switch went off is dropped with the rest.
    expect(await readUsageTally(box.history)).toEqual({ through: "2026-12-15", days: {} });

    // Back on the next day: that day goes, the ones it was off on do not.
    box.state.allowed = true;
    box.state.now = NOW + DAY_MS;
    await box.count(NOW + DAY_MS);
    await box.pass();
    expect(box.sent).toEqual([]);
    box.state.now = NOW + 2 * DAY_MS;
    await box.pass();
    expect(box.sent).toEqual(["2026-12-16"]);
});

test("a sandbox with no platform registration sends nothing, and keeps its days for when it has one", async () => {
    const box = harness();
    await withThreeDays(box);
    box.state.registered = false;
    await box.pass();
    expect(box.sent).toEqual([]);
    expect((await readUsageTally(box.history)).through).toBe("2026-12-10");
    box.state.registered = true;
    await box.pass();
    expect(box.sent).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"]);
});

test("a platform it cannot reach is asked again; one that refuses a day drops it", async () => {
    const box = harness();
    await withThreeDays(box);
    box.state.delivery = "retry";
    await box.pass();
    // The empty day before it had nothing to send and is dealt with; the first day with counts waits.
    expect((await readUsageTally(box.history)).through).toBe("2026-12-11");
    box.state.delivery = "dropped";
    await box.pass();
    expect(box.sent).toEqual([]);
    expect((await readUsageTally(box.history)).through).toBe("2026-12-14");
});
