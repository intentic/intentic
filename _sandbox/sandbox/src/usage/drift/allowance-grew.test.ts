import type { AccountUsage, ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, type MeterSpec, usageAt } from "@intentic/sandbox-contract/models/plan-pools";
import { pino } from "pino";
import type { ChangeListener } from "../headroom.js";
import { answerGrownAllowances, grewPast, grownPools } from "./allowance-grew.js";

// A plan that grew mid-window must end the spent allowances it was refused in: use only climbs within a window, so a
// fall is the cap rising, and nothing else.

const NOW = 1_800_000_000_000;
const RESET = NOW / 1000 + 3 * 86_400;
const WEEK = 7 * 86_400;
const FIVE_HOURS = 5 * 3_600;
// The plan's week, unless a test says otherwise.
const pool = (over: Partial<MeterSpec> = {}): MeterSpec => ({ group: { id: "plan", gates: "all" }, utilization: 100, resetsAt: RESET, periodSeconds: WEEK, ...over });
const reading = (meters: MeterSpec[], measuredAt = NOW): AccountUsage => ({ groups: allowanceGroups(meters), measuredAt });
const limit = (over: Partial<ProviderRefusal> = {}): ProviderRefusal => ({
    at: NOW - 60_000,
    kind: "limit",
    message: "You've hit your limit",
    account: "acct",
    resetsAt: RESET,
    pool: "plan:7d",
    ...over,
});

test("a pool read less used than before, ahead of its reset, grew; a renewal, jitter or a carried pool did not", () => {
    const before = reading([pool(), pool({ periodSeconds: FIVE_HOURS, utilization: 40, resetsAt: NOW / 1000 + 3_600 })], NOW - 600_000);
    expect(grownPools(before, reading([pool({ utilization: 25 }), pool({ periodSeconds: FIVE_HOURS, utilization: 40, resetsAt: NOW / 1000 + 3_600 })])).map((w) => w.id)).toEqual(["plan:7d"]);
    // A reset worked out from a countdown lands a few seconds apart and is still the same window.
    expect(grownPools(before, reading([pool({ utilization: 25, resetsAt: RESET + 40 })]))).toHaveLength(1);
    // Given back with its window closed or a new one begun, while the reset it was read with is still ahead: a reset
    // claimed on claude.ai (2026-12-25), which publishes no reset for a session nobody has spent in.
    expect(grownPools(before, reading([pool({ utilization: 0, resetsAt: undefined })])).map((w) => w.id)).toEqual(["plan:7d"]);
    expect(grownPools(before, reading([pool({ utilization: 25, resetsAt: RESET + 7 * 86_400 })])).map((w) => w.id)).toEqual(["plan:7d"]);
    // One read as its reset comes round, by a clock a minute off, or past it: its own renewal, which gives nothing back.
    const ending = reading([pool({ resetsAt: NOW / 1000 + 60 })], NOW - 600_000);
    expect(grownPools(ending, reading([pool({ utilization: 0, resetsAt: NOW / 1000 + WEEK })]))).toEqual([]);
    expect(grownPools(ending, reading([pool({ utilization: 0, resetsAt: undefined })]))).toEqual([]);
    expect(grownPools(usageAt(before, (RESET + 1) * 1000), reading([pool({ utilization: 0, resetsAt: undefined })]))).toEqual([]);
    // Rounding jitter is not growth.
    expect(grownPools(before, reading([pool({ utilization: 98 })]))).toEqual([]);
    // A pool carried forward unread, or none to compare with, says nothing.
    expect(grownPools(before, reading([pool({ utilization: 25, missingSince: NOW / 1000 })]))).toEqual([]);
    expect(grownPools(undefined, reading([pool({ utilization: 25 })]))).toEqual([]);
});

test("a grown pool answers the spent allowance refused in it once its model has room, and nothing a reading cannot measure", () => {
    const grown = reading([pool({ utilization: 25 })]);
    const grew = grownPools(reading([pool()], NOW - 600_000), grown);
    expect(grewPast(limit(), grown, grew)).toBe(true);
    // Refused in another pool, or filed after this reading: not this growth's to answer.
    expect(grewPast(limit({ pool: "plan:5h" }), grown, grew)).toBe(false);
    // A refusal filed before allowance groups names its pool by the old key, and is read as the same window.
    expect(grewPast(limit({ pool: "seven_day" }), grown, grew)).toBe(true);
    expect(grewPast(limit({ at: NOW + 1 }), grown, grew)).toBe(false);
    // A person's mark, an admin's credit and a lost seat are no reading's to answer.
    expect(grewPast(limit({ byHand: true }), grown, grew)).toBe(false);
    expect(grewPast(limit({ unmetered: true }), grown, grew)).toBe(false);
    expect(grewPast(limit({ kind: "entitlement" }), grown, grew)).toBe(false);
    // Grown, but another pool the model spends is still spent.
    const stillSpent = reading([pool({ utilization: 25 }), pool({ periodSeconds: FIVE_HOURS, utilization: 100, resetsAt: NOW / 1000 + 3_600 })]);
    expect(grewPast(limit({ pool: undefined }), stillSpent, grownPools(reading([pool(), pool({ periodSeconds: FIVE_HOURS, resetsAt: NOW / 1000 + 3_600 })]), stillSpent))).toBe(false);
    // One the ledger could not pin to a pool is answered by any pool its model spends growing.
    expect(grewPast(limit({ pool: undefined }), grown, grew)).toBe(true);
});

test("a reading that grew drops the refusals it answers on that account alone, named as the provider's list names it", async () => {
    let hear: ChangeListener = () => {};
    const drops: { provider: string; picked: ProviderRefusal[] }[] = [];
    const answered = limit({ account: "a.json" });
    const filed = [answered, limit({ account: "b.json" }), limit({ account: "a.json", byHand: true })];
    const stop = answerGrownAllowances({
        headroom: {
            onChange: (listener) => {
                hear = listener;
                return () => {};
            },
        },
        providerRefusals: {
            drop: async (provider, which) => {
                drops.push({ provider, picked: filed.filter(which) });
                return true;
            },
        },
        logger: pino({ level: "silent" }),
    });

    hear("codex", "codex:a.json", reading([pool({ utilization: 25 })]), reading([pool()], NOW - 600_000));
    // Nothing grew: nothing is asked of the ledger.
    hear("codex", "codex:b.json", reading([pool()]), reading([pool()], NOW - 600_000));
    hear("codex", "codex:b.json", undefined);
    await Promise.resolve();
    expect(drops).toEqual([{ provider: "codex", picked: [answered] }]);
    stop();
});
