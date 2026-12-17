import type { AccountUsage, UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import pino from "pino";
import type { HeadroomTarget } from "../headroom.js";
import { continueReading, missingPools, sweptReadings } from "./continuity.js";

// A provider that changes its answer must look different from one whose account changed: a pool that stops being
// reported is kept and marked, and a model no pool covers is named.

const NOW = 1_800_000_000_000;
const window = (over: Partial<UsageWindow> & Pick<UsageWindow, "kind">): UsageWindow => ({
    utilization: 40,
    resetsAt: NOW / 1000 + 3_600,
    gates: "all",
    ...over,
});
const GEMINI = window({ kind: "google:gemini-weekly", label: "Gemini models", utilization: 47, gates: { models: ["gemini"] } });
const THIRD_PARTY = window({ kind: "google:3p-weekly", utilization: 100, gates: { models: ["claude", "gpt"] } });

test("a whole reading keeps a pool the last one named, marked with when it went missing", () => {
    const previous: AccountUsage = { windows: [GEMINI, THIRD_PARTY], measuredAt: NOW - 60_000 };
    const next: AccountUsage = { windows: [THIRD_PARTY], measuredAt: NOW };
    expect(continueReading(previous, next, true, NOW).windows).toEqual([THIRD_PARTY, { ...GEMINI, missingSince: NOW / 1000 }]);
    // Once marked, the mark keeps the instant it went missing.
    const later = continueReading({ windows: [THIRD_PARTY, { ...GEMINI, missingSince: 5 }], measuredAt: NOW }, { ...next, measuredAt: NOW + 1 }, true, NOW);
    expect(later.windows[1]?.missingSince).toBe(5);
    // A partial reading (a turn's stream) replaces as it always did.
    expect(continueReading(previous, next, false, NOW).windows).toEqual([THIRD_PARTY]);
});

// 2026-12-17: an upgraded plan's provider stopped naming the old plan's spent pool, which then held the account at 0%
// until its window closed, and a re-measure could not move it.
test("a whole reading somebody pressed for lets a pool it no longer names go, and keeps what it does not restate", () => {
    const previous: AccountUsage = { windows: [GEMINI, THIRD_PARTY], measuredAt: NOW - 60_000, unavailableModels: { models: ["gpt"] } };
    const pressed = continueReading(previous, { windows: [THIRD_PARTY], measuredAt: NOW }, true, NOW, false);
    expect(pressed.windows).toEqual([THIRD_PARTY]);
    expect(pressed.unavailableModels).toEqual({ models: ["gpt"] });
    // One already carried goes too.
    const carried: AccountUsage = { windows: [THIRD_PARTY, { ...GEMINI, missingSince: 5 }], measuredAt: NOW - 60_000 };
    expect(continueReading(carried, { windows: [THIRD_PARTY], measuredAt: NOW }, true, NOW, false).windows).toEqual([THIRD_PARTY]);
});

test("a missing pool whose window has closed is not carried, and neither is a lapsed one", () => {
    const closed = { ...GEMINI, resetsAt: NOW / 1000 - 1 };
    expect(missingPools({ windows: [closed, THIRD_PARTY], measuredAt: NOW - 60_000 }, { windows: [THIRD_PARTY], measuredAt: NOW }, NOW)).toEqual([]);
    const lapsed = { ...GEMINI, lapsedAt: NOW / 1000 - 10 };
    expect(missingPools({ windows: [lapsed], measuredAt: NOW }, { windows: [THIRD_PARTY], measuredAt: NOW }, NOW)).toEqual([]);
});

// 2026-11-19: the length a reader stated (UsageWindow.periodSeconds) rides with the pool it is carried on, and is what
// says how long a pool with no published reset may be carried.
test("a pool carried forward keeps the length its reader stated, and is carried only within it", () => {
    const burst: UsageWindow = { kind: "google:gemini-burst", label: "Gemini models", utilization: 60, periodSeconds: 7_200, gates: { models: ["gemini"] } };
    const next: AccountUsage = { windows: [THIRD_PARTY], measuredAt: NOW };
    // Read an hour ago, its two-hour window is still open: carried, length and all.
    expect(continueReading({ windows: [burst, THIRD_PARTY], measuredAt: NOW - 3_600_000 }, next, true, NOW).windows).toEqual([
        THIRD_PARTY,
        { ...burst, missingSince: NOW / 1000 },
    ]);
    // Read three hours ago, its window has closed, though nothing in its name says how long it runs.
    expect(missingPools({ windows: [burst, THIRD_PARTY], measuredAt: NOW - 3 * 3_600_000 }, next, NOW)).toEqual([]);
});

test("models no pool covers are kept by a partial reading only while none of its pools covers them", () => {
    const previous: AccountUsage = { windows: [THIRD_PARTY], measuredAt: NOW, uncovered: ["gemini-3.8-flash-high"] };
    expect(continueReading(previous, { windows: [THIRD_PARTY], measuredAt: NOW + 1 }, false, NOW).uncovered).toEqual(["gemini-3.8-flash-high"]);
    expect(continueReading(previous, { windows: [THIRD_PARTY, GEMINI], measuredAt: NOW + 1 }, false, NOW)).not.toHaveProperty("uncovered");
    // A whole reading says its own: one that found everything covered drops the old list.
    expect(continueReading(previous, { windows: [THIRD_PARTY], measuredAt: NOW + 1 }, true, NOW)).not.toHaveProperty("uncovered");
});

const target = (over: Partial<HeadroomTarget> = {}): HeadroomTarget => ({
    key: "gemini:a.json",
    provider: "gemini",
    whole: true,
    read: async () => ({ windows: [] }),
    ...over,
});

const capture = () => {
    const written: string[] = [];
    return { logger: pino({ level: "info" }, { write: (line: string) => written.push(line) }), written };
};

test("a swept reading names the models no pool covers, and says each gap once", async () => {
    const { logger, written } = capture();
    const stored = new Map<string, AccountUsage>([["gemini:a.json", { windows: [GEMINI, THIRD_PARTY], measuredAt: NOW - 60_000 }]]);
    const swept = sweptReadings({ store: { read: async () => Object.fromEntries(stored) }, logger });
    const served = target({ served: async () => [{ id: "claude-opus-4-6-thinking" }, { id: "gemini-3.8-flash-high" }] });

    const first = await swept(served, { windows: [THIRD_PARTY] });
    expect(first.uncovered).toEqual(["gemini-3.8-flash-high"]);
    expect(written).toEqual([expect.stringContaining("serves models no pool in its reading covers"), expect.stringContaining("stopped reporting a pool")]);

    // The same gaps on the next sweep are not said again: the pool is marked missing by now.
    stored.set("gemini:a.json", { windows: [THIRD_PARTY, { ...GEMINI, missingSince: NOW / 1000 }], measuredAt: NOW });
    await swept(served, { windows: [THIRD_PARTY] });
    expect(written).toHaveLength(2);

    // A model list that cannot be read costs the check, never the reading.
    const unlisted = await swept(target({ key: "gemini:b.json", served: async () => { throw new Error("proxy down"); } }), { windows: [THIRD_PARTY] });
    expect(unlisted).not.toHaveProperty("uncovered");
});

// 2026-12-17: Google stopped returning `google:gemini-weekly` while `fetchAvailableModels` reported the same weekly
// Gemini allowance as `google:models:gemini` at 0%. Carrying the old 100% bucket forward beside the fresh one kept
// every Gemini 4 Neon model spent for days.
test("a pool replaced by a live reading of the same allowance under another key is not carried forward", () => {
    const weeklySummary = window({
        kind: "google:gemini-weekly",
        label: "Gemini Models · Weekly Limit Remaining",
        utilization: 100,
        periodSeconds: 7 * 86_400,
        gates: { models: ["gemini"] },
    });
    const weeklyPerModel = window({
        kind: "google:models:gemini",
        label: "Gemini models",
        utilization: 0,
        periodSeconds: 7 * 86_400,
        gates: { models: ["gemini"] },
    });
    const previous: AccountUsage = { windows: [weeklySummary, THIRD_PARTY], measuredAt: NOW - 60_000 };
    const next: AccountUsage = { windows: [THIRD_PARTY, weeklyPerModel], measuredAt: NOW };
    expect(continueReading(previous, next, true, NOW).windows).toEqual([THIRD_PARTY, weeklyPerModel]);

    // A shorter window of the same family (`google:gemini-5h`) is a separate allowance and is still carried.
    const fiveHour = window({ kind: "google:gemini-5h", utilization: 80, periodSeconds: 5 * 3_600, gates: { models: ["gemini"] } });
    expect(continueReading({ windows: [fiveHour, weeklySummary], measuredAt: NOW - 60_000 }, { windows: [weeklyPerModel], measuredAt: NOW }, true, NOW).windows).toEqual([
        weeklyPerModel,
        { ...fiveHour, missingSince: NOW / 1000 },
    ]);
});

test("a full pool disproved by an answered turn is not carried forward once the provider stops reporting it", () => {
    const spentGemini = window({ kind: "google:gemini-weekly", utilization: 100, periodSeconds: 7 * 86_400, gates: { models: ["gemini"] } });
    const previous: AccountUsage = {
        windows: [spentGemini, THIRD_PARTY],
        measuredAt: NOW - 60_000,
        contradicted: { at: NOW - 10_000, model: "gemini-4-neon" },
    };
    expect(continueReading(previous, { windows: [THIRD_PARTY], measuredAt: NOW }, true, NOW).windows).toEqual([THIRD_PARTY]);
    // With paid credits behind it, an answered turn does not disprove the plan pool.
    expect(continueReading({ ...previous, paidCredits: true }, { windows: [THIRD_PARTY], measuredAt: NOW }, true, NOW).windows).toEqual([
        THIRD_PARTY,
        { ...spentGemini, missingSince: NOW / 1000 },
    ]);
});

test("a pressed read says the pool it lets go, even one already marked missing", async () => {
    const { logger, written } = capture();
    const stored = { "gemini:a.json": { windows: [THIRD_PARTY, { ...GEMINI, missingSince: NOW / 1000 }], measuredAt: NOW } };
    const swept = sweptReadings({ store: { read: async () => stored }, logger });
    await swept(target(), { windows: [THIRD_PARTY] }, true);
    expect(written).toEqual([expect.stringContaining("it is let go")]);
});
