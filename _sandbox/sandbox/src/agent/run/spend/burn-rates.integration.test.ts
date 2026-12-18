import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { createBurnRates, POOL_ACCOUNT } from "./burn-rates.js";
import { fileReadingsLog } from "./readings-log.js";

const RESET = 1_792_522_800;
const T0 = Date.parse("2026-10-20T15:37:00Z");
const MIN = 60_000;
const PLAN = { id: PLAN_GROUP, gates: "all" } as const;

const reading = (fiveHour: number, weekly: number, minute: number): AccountUsage => ({
    groups: allowanceGroups([
        { group: PLAN, periodSeconds: 18_000, utilization: fiveHour, resetsAt: RESET },
        { group: PLAN, periodSeconds: 604_800, utilization: weekly, resetsAt: RESET + 3 * 86_400 },
    ]),
    measuredAt: T0 + minute * MIN,
});

describe("what the sandbox learns of how fast its agents spend", () => {
    it("learns each window's cost per point from the meter, keeps it across a restart, and logs only readings that moved", async () => {
        const dir = mkdtempSync(join(tmpdir(), "burn-rates-"));
        const log = fileReadingsLog(join(dir, "usage-readings.jsonl"));
        // 1.5M metered a minute on radarsu.
        const metered = (provider: string, account: string, from: number, to: number): number =>
            provider === "claude" && account === "radarsu" ? ((to - from) / MIN) * 1_500_000 : 0;
        const path = join(dir, "burn-rates.json");
        const rates = createBurnRates({ path, log, metered, now: () => T0 + 70 * MIN });
        await rates.reading("claude", "radarsu", reading(16, 55, 0));
        await rates.reading("claude", "radarsu", reading(16, 55, 1));
        await rates.reading("claude", "radarsu", reading(100, 64, 62));
        // 93M over 84 five-hour points and 9 weekly ones.
        expect(rates.tokensPerPoint("claude", "radarsu", "plan:5h")).toBeCloseTo(93_000_000 / 84);
        expect(rates.tokensPerPoint("claude", "radarsu", "plan:7d")).toBeCloseTo(93_000_000 / 9);
        expect(rates.tokensPerPoint("claude", "artur", "plan:5h")).toBeUndefined();
        expect(readFileSync(join(dir, "usage-readings.jsonl"), "utf8").trim().split("\n")).toHaveLength(2);

        await rates.turnEnded({ provider: "claude", model: "claude-opus-5-5", startedAt: T0, endedAt: T0 + 60 * MIN, weighted: 9_000_000, child: true });
        // A short turn says how long a child ran, not a pace.
        await rates.turnEnded({ provider: "claude", model: "claude-opus-5-5", startedAt: T0, endedAt: T0 + 2 * MIN, weighted: 9_000_000, child: true });
        expect(rates.modelPace("claude", "claude-opus-5-5")?.tokensPerHour).toBeCloseTo(9_000_000);

        const again = createBurnRates({ path, log, metered });
        await again.ready();
        expect(again.tokensPerPoint("claude", "radarsu", "plan:5h")).toBeCloseTo(93_000_000 / 84);
        // An hour, then two minutes: 1 × 0.7 + (2 / 60) × 0.3.
        expect(again.modelPace("claude", "claude-opus-5-5")?.childHours).toBeCloseTo(0.71, 2);
    });

    it("resolves pre-group pool keys from an existing burn-rates.json without rewriting it", async () => {
        const dir = mkdtempSync(join(tmpdir(), "burn-rates-legacy-"));
        const path = join(dir, "burn-rates.json");
        const stored = JSON.stringify({
            points: {
                "claude\u0000radarsu": {
                    five_hour: { value: 1_100_000, samples: 4, at: T0 },
                    seven_day: { value: 9_300_000, samples: 2, at: T0 },
                },
            },
            models: {},
        });
        writeFileSync(path, stored);
        const rates = createBurnRates({ path, log: fileReadingsLog(join(dir, "usage-readings.jsonl")) });
        await rates.ready();
        expect(rates.tokensPerPoint("claude", "radarsu", "plan:5h")).toBe(1_100_000);
        expect(rates.tokensPerPoint("claude", "radarsu", "plan:7d")).toBe(9_300_000);
        expect(readFileSync(path, "utf8")).toBe(stored);
    });
});

// A routed provider's turns are filed under no account, so what its accounts' windows moved is learned for the pool, off
// everything the provider spent; Claude, whose turns are placed on an account, keeps its figure per account alone.
describe("what the sandbox learns of a routed provider's pool", () => {
    it("learns the pool's cost per point from the provider's whole spend", async () => {
        const dir = mkdtempSync(join(tmpdir(), "burn-rates-pool-"));
        const log = fileReadingsLog(join(dir, "usage-readings.jsonl"));
        // 1M a minute on Kimi, none of it filed under an account.
        const providerMetered = (provider: string, from: number, to: number): number => (provider === "kimi" ? ((to - from) / MIN) * 1_000_000 : 0);
        const rates = createBurnRates({ path: join(dir, "burn-rates.json"), log, metered: () => 0, providerMetered, now: () => T0 + 20 * MIN });
        await rates.reading("kimi", "kimi-a.json", reading(0, 40, 0));
        await rates.reading("kimi", "kimi-a.json", reading(20, 48, 10));
        // 10M over 20 five-hour points and 8 weekly ones.
        expect(rates.tokensPerPoint("kimi", POOL_ACCOUNT, "plan:5h")).toBeCloseTo(500_000);
        expect(rates.tokensPerPoint("kimi", POOL_ACCOUNT, "plan:7d")).toBeCloseTo(1_250_000);
        expect(rates.tokensPerPoint("kimi", "kimi-a.json", "plan:5h")).toBeUndefined();

        await rates.reading("claude", "radarsu", reading(0, 40, 0));
        await rates.reading("claude", "radarsu", reading(20, 48, 10));
        expect(rates.tokensPerPoint("claude", POOL_ACCOUNT, "plan:5h")).toBeUndefined();
    });
});
