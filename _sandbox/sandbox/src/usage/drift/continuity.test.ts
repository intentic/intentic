import type { AccountUsage, UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, type GroupSpec, type MeterSpec, windowsOf } from "@intentic/sandbox-contract/models/plan-pools";
import pino from "pino";
import type { HeadroomTarget } from "../headroom.js";
import { continueReading, keepStatedLengths, missingPools, onlyClockMoved, sweptReadings } from "./continuity.js";

// A provider that changes its answer must look different from one whose account changed: a window that stops being
// reported is kept and marked, a model no window covers is named, and a length once stated is not lost to a reading that
// does not state it.

const NOW = 1_800_000_000_000;
const HOUR = 3_600;
const WEEK = 7 * 86_400;
const GEMINI_MODELS: GroupSpec = { id: "gemini", label: "Gemini models", gates: { models: ["gemini"] } };
const THIRD_PARTY_MODELS: GroupSpec = { id: "3p", label: "Claude and GPT models", gates: { models: ["claude", "gpt"] } };

const meter = (group: GroupSpec, over: Partial<MeterSpec> = {}): MeterSpec => ({ group, utilization: 40, resetsAt: NOW / 1000 + HOUR, ...over });
const GEMINI = meter(GEMINI_MODELS, { utilization: 47, periodSeconds: WEEK });
const THIRD_PARTY = meter(THIRD_PARTY_MODELS, { utilization: 100, periodSeconds: WEEK });

const reading = (meters: readonly MeterSpec[], over: Partial<AccountUsage> = {}): AccountUsage => ({ groups: allowanceGroups(meters), measuredAt: NOW, ...over });
// What a reading holds, as ids with the facts a test is about.
const held = (usage: AccountUsage): Pick<UsageWindow, "id" | "utilization" | "periodSeconds" | "missingSince">[] =>
    windowsOf(usage).map(({ id, utilization, periodSeconds, missingSince }) => ({ id, utilization, periodSeconds, missingSince }));
const missing = (usage: AccountUsage, at = NOW / 1000): AccountUsage =>
    ({ ...usage, groups: usage.groups.map((group) => ({ ...group, windows: group.windows.map((window) => ({ ...window, missingSince: at })) })) });

test("a whole reading keeps a window the last one named, marked with when it went missing", () => {
    const previous = reading([GEMINI, THIRD_PARTY], { measuredAt: NOW - 60_000 });
    const next = reading([THIRD_PARTY]);
    expect(held(continueReading(previous, next, true, NOW))).toEqual([
        { id: "3p:7d", utilization: 100, periodSeconds: WEEK, missingSince: undefined },
        { id: "gemini:7d", utilization: 47, periodSeconds: WEEK, missingSince: NOW / 1000 },
    ]);
    // Once marked, the mark keeps the instant it went missing.
    const marked: AccountUsage = { ...reading([THIRD_PARTY]), groups: [...reading([THIRD_PARTY]).groups, ...missing(reading([GEMINI]), 5).groups] };
    const later = continueReading(marked, { ...next, measuredAt: NOW + 1 }, true, NOW);
    expect(windowsOf(later)[1]?.missingSince).toBe(5);
    // A partial reading (a turn's stream) replaces as it always did.
    expect(held(continueReading(previous, next, false, NOW)).map(({ id }) => id)).toEqual(["3p:7d"]);
});

test("a whole reading drops a Codex denial it no longer reports, even before the old reset", () => {
    const id = "entitlement:gpt-6-astra";
    const denial = meter({ id, gates: { models: ["gpt-6-astra"] } }, { utilization: 100 });
    const plan = meter({ id: "plan", gates: "all" }, { utilization: 24, periodSeconds: WEEK });
    const previous = reading([plan, denial], { measuredAt: NOW - 60_000 });
    expect(missingPools(previous, reading([plan]), NOW)).toEqual([]);
    expect(continueReading(previous, reading([plan]), true, NOW)).toEqual(reading([plan]));
    expect(continueReading(previous, reading([plan, denial]), true, NOW)).toEqual(reading([plan, denial]));
});

// 2026-12-17: an upgraded plan's provider stopped naming the old plan's spent pool, which then held the account at 0%
// until its window closed, and a re-measure could not move it.
test("a whole reading somebody pressed for lets a window it no longer names go, and keeps what it does not restate", () => {
    const previous = reading([GEMINI, THIRD_PARTY], { measuredAt: NOW - 60_000, unavailableModels: { models: ["gpt"] } });
    const pressed = continueReading(previous, reading([THIRD_PARTY]), true, NOW, false);
    expect(held(pressed).map(({ id }) => id)).toEqual(["3p:7d"]);
    expect(pressed.unavailableModels).toEqual({ models: ["gpt"] });
    // One already carried goes too.
    const carried: AccountUsage = { ...reading([THIRD_PARTY], { measuredAt: NOW - 60_000 }), groups: [...reading([THIRD_PARTY]).groups, ...missing(reading([GEMINI]), 5).groups] };
    expect(held(continueReading(carried, reading([THIRD_PARTY]), true, NOW, false)).map(({ id }) => id)).toEqual(["3p:7d"]);
});

test("a missing window whose window has closed is not carried, and neither is a lapsed one", () => {
    const closed = meter(GEMINI_MODELS, { periodSeconds: WEEK, resetsAt: NOW / 1000 - 1 });
    expect(missingPools(reading([closed, THIRD_PARTY], { measuredAt: NOW - 60_000 }), reading([THIRD_PARTY]), NOW)).toEqual([]);
    const lapsed = meter(GEMINI_MODELS, { periodSeconds: WEEK, lapsedAt: NOW / 1000 - 10 });
    expect(missingPools(reading([lapsed]), reading([THIRD_PARTY]), NOW)).toEqual([]);
});

// 2026-11-19: the length a reader stated (UsageWindow.periodSeconds) rides with the window it is carried on, and is what
// says how long a window with no published reset may be carried.
test("a window carried forward keeps the length its reader stated, and is carried only within it", () => {
    const burst = meter(GEMINI_MODELS, { utilization: 60, periodSeconds: 2 * HOUR, resetsAt: undefined });
    const next = reading([THIRD_PARTY]);
    // Read an hour ago, its two-hour window is still open: carried, length and all.
    expect(held(continueReading(reading([burst, THIRD_PARTY], { measuredAt: NOW - HOUR * 1000 }), next, true, NOW))).toEqual([
        { id: "3p:7d", utilization: 100, periodSeconds: WEEK, missingSince: undefined },
        { id: "gemini:2h", utilization: 60, periodSeconds: 2 * HOUR, missingSince: NOW / 1000 },
    ]);
    // Read three hours ago, its window has closed.
    expect(missingPools(reading([burst, THIRD_PARTY], { measuredAt: NOW - 3 * HOUR * 1000 }), next, NOW)).toEqual([]);
});

test("models no window covers are kept by a partial reading only while none of its windows covers them", () => {
    const previous = reading([THIRD_PARTY], { uncovered: ["gemini-3.8-flash-high"] });
    expect(continueReading(previous, reading([THIRD_PARTY], { measuredAt: NOW + 1 }), false, NOW).uncovered).toEqual(["gemini-3.8-flash-high"]);
    expect(continueReading(previous, reading([THIRD_PARTY, GEMINI], { measuredAt: NOW + 1 }), false, NOW)).not.toHaveProperty("uncovered");
    // A whole reading says its own: one that found everything covered drops the old list.
    expect(continueReading(previous, reading([THIRD_PARTY], { measuredAt: NOW + 1 }), true, NOW)).not.toHaveProperty("uncovered");
});

// 2026-12-17: Google's summary stated its Gemini allowance renews every five hours; while the summary was unreadable the
// per-model view stood in, which states no length, and its reader was made to state a week.
test("a window read with no length takes the length the last reading stated for it", () => {
    const stated = reading([meter(GEMINI_MODELS, { utilization: 80, periodSeconds: 5 * HOUR, resetsAt: NOW / 1000 + 4 * HOUR })], { measuredAt: NOW - 60_000 });
    const unstated = reading([meter(GEMINI_MODELS, { utilization: 85, resetsAt: NOW / 1000 + 4 * HOUR })]);
    expect(held(unstated).map(({ id }) => id)).toEqual(["gemini"]);
    const kept = continueReading(stated, unstated, true, NOW);
    expect(held(kept)).toEqual([{ id: "gemini:5h", utilization: 85, periodSeconds: 5 * HOUR, missingSince: undefined }]);
    // And keeps it on every reading after, while the summary stays away.
    expect(held(continueReading(kept, { ...unstated, measuredAt: NOW + 60_000 }, true, NOW + 60_000)).map(({ id }) => id)).toEqual(["gemini:5h"]);

    // A reset further off than the stated length is another window: its length stays unknown, and the five-hour one is
    // carried as missing.
    const farther = reading([meter(GEMINI_MODELS, { resetsAt: NOW / 1000 + 3 * 86_400 })]);
    expect(held(continueReading(stated, farther, true, NOW)).map(({ id, missingSince }) => [id, missingSince])).toEqual([
        ["gemini:5h", NOW / 1000],
        ["gemini", undefined],
    ]);
});

test("a window of unknown length is the stated one whose reset it repeats, or stays unknown where two fit", () => {
    const fiveHour = meter(GEMINI_MODELS, { periodSeconds: 5 * HOUR, resetsAt: NOW / 1000 + 4 * HOUR });
    const week = meter(GEMINI_MODELS, { periodSeconds: WEEK, resetsAt: NOW / 1000 + 2 * 86_400 });
    const previous = reading([fiveHour, week], { measuredAt: NOW - 60_000 });
    // Four hours off fits both a five-hour window and a week: the five-hour one, whose reset it repeats.
    expect(held(keepStatedLengths(previous, reading([meter(GEMINI_MODELS, { resetsAt: NOW / 1000 + 4 * HOUR })]))).map(({ id }) => id)).toEqual(["gemini:5h"]);
    // Two hours off repeats neither: unknown, never guessed.
    expect(held(keepStatedLengths(previous, reading([meter(GEMINI_MODELS, { resetsAt: NOW / 1000 + 2 * HOUR })]))).map(({ id }) => id)).toEqual(["gemini"]);
    // A window the new reading states itself is never renamed.
    expect(held(keepStatedLengths(previous, reading([week]))).map(({ id }) => id)).toEqual(["gemini:7d"]);
});

test("a window whose length was unknown is not carried once a reading states its length", () => {
    const unknown = reading([meter(GEMINI_MODELS, { utilization: 100 })], { measuredAt: NOW - 60_000 });
    const stated = reading([meter(GEMINI_MODELS, { utilization: 10, periodSeconds: 5 * HOUR })]);
    expect(held(continueReading(unknown, stated, true, NOW)).map(({ id, utilization }) => [id, utilization])).toEqual([["gemini:5h", 10]]);
});

// 2026-12-17: Google stopped returning its summary's weekly Gemini bucket while `fetchAvailableModels` reported the same
// weekly allowance at 0%; read under two keys, the old 100% bucket was carried beside the fresh one and kept every
// Gemini 4 Neon model spent for days. Both endpoints now name the window alike.
test("one window read by another endpoint replaces the last reading of it", () => {
    const summary = meter(GEMINI_MODELS, { label: "Gemini Models · Weekly Limit Remaining", utilization: 100, periodSeconds: WEEK });
    const perModel = meter(GEMINI_MODELS, { utilization: 0, periodSeconds: WEEK });
    const previous = reading([summary, THIRD_PARTY], { measuredAt: NOW - 60_000 });
    expect(held(continueReading(previous, reading([THIRD_PARTY, perModel]), true, NOW)).map(({ id, utilization }) => [id, utilization])).toEqual([
        ["3p:7d", 100],
        ["gemini:7d", 0],
    ]);

    // A shorter window of the same family is a window of its own and is still carried.
    const fiveHour = meter(GEMINI_MODELS, { utilization: 80, periodSeconds: 5 * HOUR });
    expect(
        held(continueReading(reading([fiveHour, summary], { measuredAt: NOW - 60_000 }), reading([perModel]), true, NOW)).map(({ id, missingSince }) => [id, missingSince]),
    ).toEqual([
        ["gemini:7d", undefined],
        ["gemini:5h", NOW / 1000],
    ]);
});

test("a full window disproved by an answered turn is not carried forward once the provider stops reporting it", () => {
    const spentGemini = meter(GEMINI_MODELS, { utilization: 100, periodSeconds: WEEK });
    const previous = reading([spentGemini, THIRD_PARTY], { measuredAt: NOW - 60_000, contradicted: { at: NOW - 10_000, model: "gemini-4-neon" } });
    expect(held(continueReading(previous, reading([THIRD_PARTY]), true, NOW)).map(({ id }) => id)).toEqual(["3p:7d"]);
    // With paid credits behind it, an answered turn does not disprove the plan's window.
    expect(held(continueReading({ ...previous, paidCredits: true }, reading([THIRD_PARTY]), true, NOW)).map(({ id, missingSince }) => [id, missingSince])).toEqual([
        ["3p:7d", undefined],
        ["gemini:7d", NOW / 1000],
    ]);
});

const target = (over: Partial<HeadroomTarget> = {}): HeadroomTarget => ({
    key: "gemini:a.json",
    provider: "gemini",
    whole: true,
    read: async () => ({ groups: [] }),
    ...over,
});

const capture = () => {
    const written: string[] = [];
    return { logger: pino({ level: "info" }, { write: (line: string) => written.push(line) }), written };
};

test("a swept reading names the models no window covers, and says each gap once", async () => {
    const { logger, written } = capture();
    const stored = new Map<string, AccountUsage>([["gemini:a.json", reading([GEMINI, THIRD_PARTY], { measuredAt: NOW - 60_000 })]]);
    const swept = sweptReadings({ store: { read: async () => Object.fromEntries(stored) }, logger });
    const served = target({ served: async () => [{ id: "claude-opus-4-6-thinking" }, { id: "gemini-3.8-flash-high" }] });
    const thirdParty = { groups: reading([THIRD_PARTY]).groups };

    const first = await swept(served, thirdParty);
    expect(first.uncovered).toEqual(["gemini-3.8-flash-high"]);
    expect(written).toEqual([expect.stringContaining("serves models no pool in its reading covers"), expect.stringContaining("stopped reporting a pool")]);

    // The same gaps on the next sweep are not said again: the window is marked missing by now.
    stored.set("gemini:a.json", { ...reading([THIRD_PARTY]), groups: [...reading([THIRD_PARTY]).groups, ...missing(reading([GEMINI])).groups] });
    await swept(served, thirdParty);
    expect(written).toHaveLength(2);

    // A model list that cannot be read costs the check, never the reading.
    const unlisted = await swept(target({ key: "gemini:b.json", served: async () => { throw new Error("proxy down"); } }), thirdParty);
    expect(unlisted).not.toHaveProperty("uncovered");
});

test("a free plan with no meter retires the previous subscription's spent pool and an upgrade clears its priority", () => {
    const paid = reading([meter({ id: "plan", gates: "all" }, { utilization: 100 })], { freeTier: false });
    const free = continueReading(paid, reading([], { freeTier: true }), true, NOW);
    expect(free).toEqual({ measuredAt: NOW, groups: [], freeTier: true });
    expect(continueReading(free, paid, true, NOW)).toEqual(paid);
});

// 2026-12-24: every Google account listed `paper-volcano-eap`, so one with its whole allowance spent read as one a turn
// might still run on.
test("a swept reading keeps what the provider retired, counts none of it as uncovered, and drops it once the provider does", async () => {
    const { logger } = capture();
    const stored = new Map<string, AccountUsage>();
    const swept = sweptReadings({ store: { read: async () => Object.fromEntries(stored) }, logger });
    const served = target({ served: async () => [{ id: "gemini-3.8-flash-high" }, { id: "paper-volcano-eap" }] });
    const { groups } = reading([GEMINI]);

    const first = await swept(served, { groups, retiredModels: ["paper-volcano-eap"] });
    expect(first).not.toHaveProperty("uncovered");
    const kept = continueReading(undefined, first, true, NOW);
    expect(kept.retiredModels).toEqual(["paper-volcano-eap"]);

    // The model list went unread: what it last said stands, here and in what the reading is checked against.
    stored.set("gemini:a.json", kept);
    const unread = await swept(served, { groups });
    expect(unread).not.toHaveProperty("uncovered");
    expect(continueReading(kept, unread, true, NOW).retiredModels).toEqual(["paper-volcano-eap"]);

    // Read, and naming none.
    const cleared = await swept(served, { groups, retiredModels: [] });
    expect(cleared.uncovered).toEqual(["paper-volcano-eap"]);
    expect(continueReading(kept, cleared, true, NOW)).not.toHaveProperty("retiredModels");
});

test("the sweep keeps Google's last known tier across a missing check and replaces it on upgrade", async () => {
    const { logger } = capture();
    const swept = sweptReadings({ store: { read: async () => ({}) }, logger });
    const { groups } = reading([GEMINI]);
    const free = await swept(target(), { groups, freeTier: true, disabledModels: ["gemini-pro"] });
    expect(free.freeTier).toBe(true);
    const unread = continueReading(free, await swept(target(), { groups }), true);
    expect(unread.freeTier).toBe(true);
    expect(unread.disabledModels).toEqual(["gemini-pro"]);
    const upgraded = continueReading(unread, await swept(target(), { groups, freeTier: false, disabledModels: [] }), true);
    expect(upgraded.freeTier).toBe(false);
    expect(upgraded).not.toHaveProperty("disabledModels");
    expect(onlyClockMoved(unread, upgraded)).toBe(false);
});

// 2026-12-23: the readers named the credits and the sweep dropped them, so no stored reading ever carried the mark.
test("a swept reading keeps that paid credits stand behind the plan", async () => {
    const { logger } = capture();
    const swept = sweptReadings({ store: { read: async () => ({}) }, logger });
    const { groups } = reading([GEMINI]);
    expect((await swept(target(), { groups, paidCredits: true })).paidCredits).toBe(true);
    expect(await swept(target(), { groups })).not.toHaveProperty("paidCredits");
});

// 2026-12-22: 7,115 of a day and a half's 7,133 Gemini readings differed from the one before only in when they were taken,
// the reset of a window nothing was spent in included: it opens on each read, one whole length away.
test("a reading that repeats the last at a later time moved only its clock, whatever its resets are worked out from", () => {
    const later = NOW + 180_000;
    const spent = meter(THIRD_PARTY_MODELS, { utilization: 60, periodSeconds: WEEK, resetsAt: NOW / 1000 + 5 * HOUR });
    const unused = (at: number) => meter(GEMINI_MODELS, { utilization: 0, periodSeconds: WEEK, resetsAt: at / 1000 + WEEK });
    const before = reading([unused(NOW), spent]);
    expect(onlyClockMoved(before, reading([unused(later), spent], { measuredAt: later }))).toBe(true);
    expect(onlyClockMoved(before, reading([unused(later + 4_000), { ...spent, resetsAt: spent.resetsAt! + 1 }], { measuredAt: later }))).toBe(true);
});

test("anything a reading says besides its clocks is news", () => {
    const later = NOW + 180_000;
    const unused = meter(GEMINI_MODELS, { utilization: 0, periodSeconds: WEEK, resetsAt: NOW / 1000 + WEEK });
    const spent = meter(THIRD_PARTY_MODELS, { utilization: 60, periodSeconds: WEEK, resetsAt: NOW / 1000 + 5 * HOUR });
    const before = reading([unused, spent]);
    const after = (meters: readonly MeterSpec[], over: Partial<AccountUsage> = {}) => reading(meters, { measuredAt: later, ...over });
    // The first reading of an account, a figure, a window that opened, one that renewed, one gone, and one with no reset now.
    expect(onlyClockMoved(undefined, before)).toBe(false);
    expect(onlyClockMoved(before, after([unused, { ...spent, utilization: 61 }]))).toBe(false);
    expect(onlyClockMoved(before, after([{ ...unused, utilization: 1 }, spent]))).toBe(false);
    expect(onlyClockMoved(before, after([unused, { ...spent, resetsAt: spent.resetsAt! + 180 }]))).toBe(false);
    expect(onlyClockMoved(before, after([unused, { ...spent, resetsAt: spent.resetsAt! + WEEK }]))).toBe(false);
    expect(onlyClockMoved(before, after([spent]))).toBe(false);
    expect(onlyClockMoved(before, after([unused, { ...spent, resetsAt: undefined }]))).toBe(false);
    // What stands beside the windows: a failed re-read ending, a contradiction, a model the plan lost.
    expect(onlyClockMoved({ ...before, unread: { since: NOW, reason: "no" } }, after([unused, spent]))).toBe(false);
    expect(onlyClockMoved(before, after([unused, spent], { contradicted: { at: later, model: "gemini-3-pro" } }))).toBe(false);
    expect(onlyClockMoved(before, after([unused, spent], { unavailableModels: { models: ["gpt"] } }))).toBe(false);
});
