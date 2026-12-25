import {
    allowanceGroups,
    answerCovers,
    bestWithRoom,
    bindingWindow,
    capacityValidUntil,
    FLAPPING_WINDOW_MS,
    flappingAccounts,
    fleetCapacity,
    gatesModel,
    gatingWindows,
    GOOGLE_GEMINI_GROUP,
    GOOGLE_THIRD_PARTY_GROUP,
    type GroupSpec,
    judgedReading,
    legacyUsage,
    legacyWindowId,
    type MeterSpec,
    namedPeriod,
    NEARLY_OUT_ROOM,
    PLAN_GROUP,
    preferredAccount,
    readingHeadroom,
    refusalAppliesToModel,
    refusalGatesModel,
    refusalVerdict,
    refusedInstant,
    refusedPoolOf,
    refusedPoolReset,
    renewalOf,
    sameGates,
    scopedWindow,
    type ServiceFacts,
    serviceJudge,
    serviceState,
    serviceStates,
    stampedRefusal,
    uncoveredModels,
    usageAt,
    windowById,
    windowFor,
    windowId,
    windowLive,
    windowPeriod,
    windowsOf,
} from "./plan-pools.js";
import type { AccountState, AccountUsage, ProviderRefusal, UsageWindow } from "../schemas/providers/plan-limits.js";

// One rule for which pool blocks a given model, shared by the daemon and the browser: a plan can meter models
// separately, so the account's fullest pool need not be the model's own.

const HOUR = 3_600;
const DAY = 86_400;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;

const PLAN: GroupSpec = { id: PLAN_GROUP, gates: "all" };
const THIRD_PARTY: GroupSpec = { id: GOOGLE_THIRD_PARTY_GROUP, label: "Claude and GPT models", gates: { models: ["claude", "gpt"] } };
const GEMINI: GroupSpec = { id: GOOGLE_GEMINI_GROUP, label: "Gemini models", gates: { models: ["gemini"] } };
const COWORK: GroupSpec = { id: "surface:cowork", label: "Cowork", gates: "none" };
const WEB: GroupSpec = { id: "surface:web", label: "Web", gates: "none" };

const meter = (over: Partial<MeterSpec> = {}): MeterSpec => ({ group: PLAN, utilization: 10, ...over });
const window = (over: Partial<UsageWindow> & Pick<UsageWindow, "id">): UsageWindow => ({ utilization: 10, gates: "all", ...over });
const at = (measuredAt: number, ...meters: MeterSpec[]): AccountUsage => ({ groups: allowanceGroups(meters), measuredAt });
const usage = (...meters: MeterSpec[]): AccountUsage => at(0, ...meters);

const GOOGLE = usage(
    meter({ group: GEMINI, label: "Gemini models", periodSeconds: WEEK, utilization: 100 }),
    meter({ group: THIRD_PARTY, label: "Claude and GPT models", periodSeconds: WEEK, utilization: 27 }),
);

const CLAUDE = usage(
    meter({ periodSeconds: 5 * HOUR, utilization: 12 }),
    meter({ periodSeconds: WEEK, utilization: 30 }),
    meter({ periodSeconds: WEEK, gates: { models: ["Opus"] }, label: "Opus", utilization: 100 }),
    meter({ group: COWORK, label: "Cowork", periodSeconds: WEEK, utilization: 99 }),
);

test("matches a pool's names as runs of whole words against the id and the label alike", () => {
    expect(gatesModel({ models: ["opus"] }, { id: "claude-opus-4-6" })).toBe(true);
    expect(gatesModel({ models: ["Opus"] }, { id: "some-id", label: "Claude Opus 4.6" })).toBe(true);
    expect(gatesModel({ models: ["son"] }, { id: "claude-sonnet-4-6" })).toBe(false);
    expect(gatesModel({ models: ["claude opus"] }, { id: "claude-opus-4-6" })).toBe(true);
    expect(gatesModel({ models: ["opus claude"] }, { id: "claude-opus-4-6" })).toBe(false);
    expect(gatesModel("all", { id: "anything" })).toBe(true);
    expect(gatesModel("none", { id: "anything" })).toBe(false);
});

test("a Google account spent for Gemini still has room for Claude Opus, and the other way round", () => {
    // One account, two independently metered groups (Gemini vs Claude/GPT), each on its own clock.
    expect(bindingWindow(GOOGLE, { id: "claude-opus-4-6-thinking" })?.id).toBe("3p:7d");
    expect(bindingWindow(GOOGLE, { id: "gpt-oss-120b" })?.id).toBe("3p:7d");
    expect(bindingWindow(GOOGLE, { id: "gemini-3-pro" })?.id).toBe("gemini:7d");
    // A model family with no published pool is unmeasured, not blocked.
    expect(bindingWindow(GOOGLE, { id: "kimi-k2" })).toBeUndefined();
});

test("a Claude account's spent Opus slice does not bind a Haiku call, and its own 5-hour and weekly pools do", () => {
    expect(gatingWindows(CLAUDE, { id: "claude-haiku-4-5" }).map((entry) => entry.id)).toEqual(["plan:7d", "plan:5h"]);
    expect(bindingWindow(CLAUDE, { id: "claude-haiku-4-5" })?.id).toBe("plan:7d");
    expect(bindingWindow(CLAUDE, { id: "claude-opus-4-6" })?.id).toBe("plan:7d:opus");
});

test("with no model named, the account's tightest pool is the answer, and a pool gating nothing is never it", () => {
    expect(bindingWindow(CLAUDE)?.id).toBe("plan:7d:opus");
    expect(gatingWindows(CLAUDE).map((entry) => entry.id)).toEqual(["plan:7d", "plan:7d:opus", "plan:5h"]);
    expect(bindingWindow(undefined)).toBeUndefined();
    expect(bindingWindow(usage())).toBeUndefined();
    // Tied below 100%, the shorter / sooner-resetting window binds so an idle reading does not pin the week.
    expect(
        bindingWindow(
            usage(
                meter({ periodSeconds: WEEK, utilization: 0, resetsAt: 600_000 }),
                meter({ periodSeconds: 5 * HOUR, utilization: 0, resetsAt: 20_000 }),
            ),
        )?.id,
    ).toBe("plan:5h");
    // Tied at 100%, the longer window stays binding since the shorter reopening does not free the account.
    expect(
        bindingWindow(
            usage(
                meter({ periodSeconds: WEEK, utilization: 100, resetsAt: 600_000 }),
                meter({ periodSeconds: 5 * HOUR, utilization: 100, resetsAt: 20_000 }),
            ),
        )?.id,
    ).toBe("plan:7d");
});

test("names the pool a plan meters this model by on its own, preferring the more specific and refusing a tie", () => {
    expect(scopedWindow(CLAUDE, { id: "claude-opus-4-6" })?.id).toBe("plan:7d:opus");
    // plan:5h and plan:7d meter all models, not just this one; scopedWindow needs a model-specific pool.
    expect(scopedWindow(CLAUDE, { id: "claude-haiku-4-5" })).toBeUndefined();
    const layered = usage(
        meter({ periodSeconds: WEEK, gates: { models: ["Opus"] } }),
        meter({ periodSeconds: WEEK, gates: { models: ["Claude Opus"] } }),
    );
    expect(scopedWindow(layered, { id: "claude-opus-4-6" })?.id).toBe("plan:7d:claude-opus");
    const tied = usage(
        meter({ periodSeconds: WEEK, gates: { models: ["Opus"] } }),
        meter({ periodSeconds: WEEK, gates: { models: ["Claude"] } }),
    );
    expect(scopedWindow(tied, { id: "claude-opus-4-6" })).toBeUndefined();
});

// How long a window runs. A reader whose provider states only a word (Google's `window: "weekly"`) and the converter
// of pre-group readings read words once through `namedPeriod`; every judgement afterwards reads ONLY `periodSeconds`
// via `windowPeriod`. Two things turn on it: a narrow column names the window by `short`, and a reading with no
// published reset may only be trusted for that long.

test("a window's length in words is read by namedPeriod for readers whose provider states a word and for pre-group readings", () => {
    const period = (kind: string, label?: string) => namedPeriod(label === undefined ? { kind } : { kind, label });
    expect(period("five_hour")).toEqual({ seconds: 5 * HOUR, short: "5h" });
    expect(period("seven_day")).toEqual({ seconds: WEEK, short: "wk" });
    expect(period("seven_day_opus")).toEqual({ seconds: WEEK, short: "wk" });
    // Anthropic's own key says nothing; the label the reader built from it does.
    expect(period("model:Fable", "Weekly · Fable")).toEqual({ seconds: WEEK, short: "wk" });
    expect(period("google:gemini-weekly", "Gemini Models · Weekly Limit Remaining")).toEqual({ seconds: WEEK, short: "wk" });
    expect(period("monthly", "Monthly · all models")).toEqual({ seconds: MONTH, short: "mo" });
    expect(period("claude:12_hour")).toEqual({ seconds: 12 * HOUR, short: "12h" });
    expect(period("daily")).toEqual({ seconds: DAY, short: "24h" });
    expect(period("30_minutes")).toEqual({ seconds: 1_800, short: "30m" });
    // Words naming no length answer nothing, rather than guessing one.
    expect(period("claude:tangelo")).toBeUndefined();
    expect(period("model:Fable", "Fable")).toBeUndefined();
});

// A reader states the length where the provider's answer says it (UsageWindow.periodSeconds), once, and `windowPeriod`
// reads ONLY that statement, never words on id or label: a window with no stated length is unknown, never guessed.
test("windowPeriod reads only the stated length, and names it as the words would name it", () => {
    expect(windowPeriod({ periodSeconds: DAY })).toEqual({ seconds: DAY, short: "24h" });
    expect(windowPeriod({ periodSeconds: WEEK })).toEqual({ seconds: WEEK, short: "wk" });
    expect(windowPeriod({})).toBeUndefined();
    // An id or label naming a length never makes windowPeriod guess when `periodSeconds` is absent.
    expect(windowPeriod(window({ id: "plan:5h", label: "5-hour" }))).toBeUndefined();
    expect(windowPeriod(window({ id: "gemini:7d", label: "Weekly" }))).toBeUndefined();
    const stated = (periodSeconds: number) => windowPeriod({ periodSeconds })?.short;
    expect(stated(18_000)).toBe("5h");
    expect(stated(43_200)).toBe("12h");
    expect(stated(DAY)).toBe("24h");
    expect(stated(3 * DAY)).toBe("3d");
    expect(stated(WEEK)).toBe("wk");
    expect(stated(28 * DAY)).toBe("mo");
    expect(stated(30 * DAY)).toBe("mo");
    expect(stated(31 * DAY)).toBe("mo");
    expect(stated(32 * DAY)).toBe("32d");
    expect(stated(1_800)).toBe("30m");
    expect(stated(90)).toBe("90s");

    // It is what a reading with no published reset is trusted for, and what the renewal a pick weighs is judged by.
    const NOW = 1_700_000_000_000;
    const DAY_MS = 86_400_000;
    const slice = window({ id: "plan:7d:fable", label: "Fable", utilization: 40, periodSeconds: WEEK });
    expect(windowLive(slice, NOW - 6 * DAY_MS, NOW)).toBe(true);
    expect(windowLive(slice, NOW - 8 * DAY_MS, NOW)).toBe(false);
    const fiveHour = window({ id: "plan:5h", periodSeconds: 5 * HOUR, resetsAt: 100 });
    expect(renewalOf([fiveHour, window({ id: "plan:7d:fable", label: "Fable", resetsAt: 900, periodSeconds: WEEK })])).toBe(900);
    expect(renewalOf([fiveHour, window({ id: "plan:fable", label: "Fable", resetsAt: 900 })])).toBe(100);
});

test("a reading is live until its reset, or, with none published, for one window's length after it was taken", () => {
    const NOW = 1_700_000_000_000;
    const HOUR_MS = 3_600_000;
    // A published reset is the authority whatever the window's length says, in both directions.
    expect(windowLive(window({ id: "plan:5h", periodSeconds: 5 * HOUR, resetsAt: NOW / 1_000 + 60 }), NOW - 50 * HOUR_MS, NOW)).toBe(true);
    expect(windowLive(window({ id: "plan:7d", periodSeconds: WEEK, resetsAt: NOW / 1_000 - 1 }), NOW, NOW)).toBe(false);

    // With none — what an idle five-hour pool is published with — the window's own stated length retires it.
    const idle = window({ id: "plan:5h", periodSeconds: 5 * HOUR, utilization: 0 });
    expect(windowLive(idle, NOW - 4 * HOUR_MS, NOW)).toBe(true);
    expect(windowLive(idle, NOW - 6 * HOUR_MS, NOW)).toBe(false);
    // A weekly pool read on the same morning is still describing the week it was read in.
    expect(windowLive(window({ id: "plan:7d", periodSeconds: WEEK, utilization: 78 }), NOW - 12 * HOUR_MS, NOW)).toBe(true);

    // And a pool whose length nothing states has only its reset instant; without one it stands.
    expect(windowLive(window({ id: "plan:tangelo" }), NOW - 400 * HOUR_MS, NOW)).toBe(true);
});

test("a pool whose window closed since its reading stays on the account, at the floor and marked lapsed, not dropped", () => {
    const NOW = 1_700_000_000_000;
    const HOUR_MS = 3_600_000;
    // The case that lost the five-hour row: re-reads failing for hours, the weekly pools still current.
    const stale = at(
        NOW - 8 * HOUR_MS,
        meter({ periodSeconds: 5 * HOUR, utilization: 63, resetsAt: (NOW - 5 * HOUR_MS) / 1_000, rounded: true, runsOutAt: (NOW - 6 * HOUR_MS) / 1_000 }),
        meter({ periodSeconds: WEEK, utilization: 42, resetsAt: NOW / 1_000 + 100 * 3_600 }),
        meter({ periodSeconds: WEEK, label: "Fable", utilization: 0, resetsAt: NOW / 1_000 + 100 * 3_600, gates: { models: ["Fable"] } }),
    );
    const current = usageAt(stale, NOW);
    expect(windowsOf(current).map((pool) => pool.id)).toEqual(["plan:7d", "plan:7d:fable", "plan:5h"]);
    expect(windowById(current, "plan:5h")).toEqual({
        id: "plan:5h",
        periodSeconds: 5 * HOUR,
        utilization: 0,
        gates: "all",
        within: "plan:7d",
        lapsedAt: (NOW - 5 * HOUR_MS) / 1_000,
    });
    expect(windowById(current, "plan:7d")).toBe(windowById(stale, "plan:7d"));
    expect(windowById(current, "plan:7d:fable")).toBe(windowById(stale, "plan:7d:fable"));
    // The floor binds nothing: the weekly pool is still the one that gates the next turn.
    expect(bindingWindow(current)?.id).toBe("plan:7d");
    // Applying it again changes nothing, so a surface may run it over rows the daemon already ran it over.
    expect(usageAt(current, NOW)).toBe(current);

    // An idle pool published with no reset lapses at the end of its own stated length.
    const idle = at(
        NOW - 6 * HOUR_MS,
        meter({ periodSeconds: 5 * HOUR, utilization: 0 }),
        meter({ periodSeconds: WEEK, utilization: 5, resetsAt: NOW / 1_000 + 3_600 }),
    );
    expect(windowById(usageAt(idle, NOW), "plan:5h")?.lapsedAt).toBe((NOW - HOUR_MS) / 1_000);

    // A reading with nothing current left says nothing about now: the account reads as unmeasured.
    expect(usageAt(at(NOW - 8 * HOUR_MS, meter({ periodSeconds: 5 * HOUR, utilization: 63, resetsAt: (NOW - 5 * HOUR_MS) / 1_000 })), NOW)).toBeUndefined();
    // Disabled models stay on record even once every window has closed.
    const disabled: AccountUsage = { ...at(NOW - 8 * HOUR_MS, meter({ periodSeconds: 5 * HOUR, resetsAt: (NOW - 5 * HOUR_MS) / 1_000 })), unavailableModels: { models: ["opus"] } };
    expect(usageAt(disabled, NOW)).toEqual({ ...disabled, groups: [] });
});

// Serviceability: the one verdict on whether an account can serve a turn.

const refusal = (over: Partial<ProviderRefusal> & Pick<ProviderRefusal, "kind">): ProviderRefusal => ({ at: 1_000, message: "no.", ...over });
// An instant inside every window the fixtures below read in the first seconds of the epoch (a five-hour pool measured at
// 500 ms is current until 18,000,500 ms): the rule takes each reading as it stands at the instant it judges, so a fixture
// judged by today's clock would read every such window long closed.
const SOON = 10_000;

test("spent is the contract's one line: 99.5% still has room, 100% is spent until its last full pool reopens", () => {
    expect(readingHeadroom(usage(meter({ periodSeconds: 5 * HOUR, utilization: 99.5 })))).toEqual({ kind: "ready", room: 0.5 });
    expect(
        readingHeadroom(
            usage(
                meter({ periodSeconds: 5 * HOUR, utilization: 100, resetsAt: 50 }),
                meter({ periodSeconds: WEEK, utilization: 100, resetsAt: 900 }),
            ),
        ),
    ).toEqual({ kind: "spent", reopensAt: 900 });
    expect(readingHeadroom(usage(meter({ periodSeconds: 5 * HOUR, utilization: 100 })))).toEqual({ kind: "spent" });
    expect(readingHeadroom(undefined)).toEqual({ kind: "unknown" });
    expect(readingHeadroom(CLAUDE, { id: "claude-haiku-4-5" })).toEqual({ kind: "ready", room: 70 });
    expect(readingHeadroom(CLAUDE, { id: "claude-opus-4-6" })).toEqual({ kind: "spent", pool: "Opus" });
});

// Anthropic reports whole percents: an account read at 100 kept serving turns for hours, so that reading is the line,
// not proof. Only the provider's refusal makes such a pool spent.
test("a pool read at 100 in whole percents is at the line with no room, until a refusal proves it empty", () => {
    const week = meter({ periodSeconds: WEEK, utilization: 100, resetsAt: 900, rounded: true });
    const atLine = usage(meter({ periodSeconds: 5 * HOUR, utilization: 75, rounded: true }), week);
    expect(readingHeadroom(atLine)).toEqual({ kind: "ready", room: 0, renewsAt: 900 });
    expect(readingHeadroom(atLine, { id: "claude-opus-5-5" })).toEqual({ kind: "ready", room: 0, renewsAt: 900 });
    // A precise 100 is still spent.
    expect(readingHeadroom(usage(meter({ periodSeconds: WEEK, utilization: 100, resetsAt: 900 })))).toEqual({ kind: "spent", reopensAt: 900 });
    // The provider refused it: spent until the pool reopens, and a reading still at the line does not answer that.
    const facts = { account: "a", usage: { ...atLine, measuredAt: 2_000 } };
    const refused = refusal({ kind: "limit", account: "a" });
    expect(refusalVerdict(refused, [facts], SOON)).toBe("standing");
    expect(serviceStates([facts], [refused], undefined, SOON).get("a")).toEqual({ kind: "spent", reopensAt: 900 });
});

test("with no model named, an account is spent only when no model can run on it", () => {
    // A full Opus slice leaves every other model the room of the fullest pool still open.
    expect(readingHeadroom(CLAUDE)).toEqual({ kind: "ready", room: 70 });
    expect(readingHeadroom(GOOGLE)).toEqual({ kind: "ready", room: 73 });
    // A pool gating every model, full: nothing runs, and it reopens with that pool.
    expect(
        readingHeadroom(
            usage(
                meter({ periodSeconds: WEEK, utilization: 100, resetsAt: 900 }),
                meter({ periodSeconds: WEEK, utilization: 10, gates: { models: ["Opus"] } }),
            ),
        ),
    ).toEqual({
        kind: "spent",
        reopensAt: 900,
    });
    // Every slice full: the first to reopen lets some model run again.
    expect(
        readingHeadroom(
            usage(
                meter({ group: GEMINI, periodSeconds: WEEK, utilization: 100, resetsAt: 500 }),
                meter({ group: { id: "claude", gates: { models: ["claude"] } }, periodSeconds: WEEK, utilization: 100, resetsAt: 800 }),
            ),
        ),
    ).toEqual({ kind: "spent", reopensAt: 500, pool: "Gemini models" });
});

test("a revoked sign-in outranks a lost seat, which outranks a bench, whatever the meters say", () => {
    const facts = { account: "a", usage: usage(meter({ periodSeconds: 5 * HOUR, utilization: 0 })) };
    expect(serviceState({ ...facts, needsReauth: true, seatRefusal: "no seat" }, [], undefined, Date.now())).toEqual({
        kind: "blocked",
        fix: "reconnect",
        reason: "sign-in expired",
    });
    expect(serviceState({ ...facts, seatRefusal: "Your org disabled Claude Code." }, [], undefined, Date.now())).toEqual({
        kind: "blocked",
        fix: "admin",
        reason: "Your org disabled Claude Code.",
    });
    expect(serviceState({ ...facts, cooling: { reason: "no project" } }, [], undefined, Date.now())).toEqual({
        kind: "blocked",
        fix: "reconnect",
        reason: "no project",
    });
    expect(serviceState({ ...facts, cooling: { until: 2_000 } }, [], undefined, 1_000_000)).toEqual({
        kind: "blocked",
        fix: "wait",
        reason: "cooling down",
        until: 2_000,
    });
    // One Google wants its owner to verify: neither waiting nor reconnecting lifts it, and the row carries the page.
    expect(
        serviceState({ ...facts, cooling: { reason: "Verify your account to continue.", verify: "https://accounts.google.com/v" } }, [], undefined, Date.now()),
    ).toEqual({
        kind: "blocked",
        fix: "verify",
        reason: "Verify your account to continue.",
        url: "https://accounts.google.com/v",
    });
    // A bench whose instant has passed is over.
    expect(serviceState({ ...facts, cooling: { until: 999 } }, [], undefined, 1_000_000)).toEqual({ kind: "ready", room: 100 });
});

test("a standing refusal blocks by its kind, and a limit refusal pins only the pool its model spends", () => {
    const facts = { account: "a", usage: CLAUDE };
    expect(serviceState(facts, [refusal({ kind: "auth" })], undefined, SOON)).toEqual({ kind: "blocked", fix: "reconnect", reason: "no." });
    expect(serviceState(facts, [refusal({ kind: "entitlement" })], undefined, SOON)).toEqual({ kind: "blocked", fix: "admin", reason: "no." });
    // Refused on Haiku: the 5-hour/weekly binding pool (plan:7d, 30%) reads full, so Haiku is spent too.
    expect(serviceState(facts, [refusal({ kind: "limit", model: "claude-haiku-4-5" })], { id: "claude-haiku-4-5" }, SOON)).toEqual({ kind: "spent" });
    // Refused on Opus: its own slice was already full; Haiku keeps the room its pools show.
    expect(serviceState(facts, [refusal({ kind: "limit", model: "claude-opus-4-6" })], { id: "claude-haiku-4-5" }, SOON)).toEqual({ kind: "ready", room: 70 });
    // No reading at all: the refusal is the evidence, unless it was about another model.
    expect(serviceState({ account: "a" }, [refusal({ kind: "limit" })], undefined, SOON)).toEqual({ kind: "spent" });
    expect(serviceState({ account: "a" }, [refusal({ kind: "limit", model: "opus" })], { id: "haiku" }, SOON)).toEqual({ kind: "unknown" });
});

test("a refusal stands until a later reading contradicts it, and never past its account's disconnection", () => {
    const room = at(2_000, meter({ periodSeconds: 5 * HOUR, utilization: 40 }));
    const full = at(2_000, meter({ periodSeconds: 5 * HOUR, utilization: 100 }));
    const before = at(500, meter({ periodSeconds: 5 * HOUR, utilization: 40 }));
    expect(refusalVerdict(refusal({ kind: "limit", account: "a" }), [{ account: "a", usage: room }], SOON)).toBe("answered");
    expect(refusalVerdict(refusal({ kind: "limit", account: "a" }), [{ account: "a", usage: full }], SOON)).toBe("standing");
    expect(refusalVerdict(refusal({ kind: "limit", account: "a" }), [{ account: "a", usage: before }], SOON)).toBe("standing");
    // Another account's room proves nothing about the one refused.
    expect(refusalVerdict(refusal({ kind: "limit", account: "a" }), [{ account: "a", usage: before }, { account: "b", usage: room }], SOON)).toBe("standing");
    // A refusal naming no account is answered on each account by that account's own reading: b's room frees b, not a.
    const nameless = refusal({ kind: "limit" });
    expect(refusalVerdict(nameless, [{ account: "a", usage: before }, { account: "b", usage: room }], SOON)).toBe("standing");
    expect(Object.fromEntries(serviceStates([{ account: "a", usage: before }, { account: "b", usage: room }], [nameless], undefined, SOON))).toEqual({
        a: { kind: "spent" },
        b: { kind: "ready", room: 60 },
    });
    expect(refusalVerdict(nameless, [{ account: "a", usage: room }, { account: "b", usage: room }], SOON)).toBe("answered");
    expect(refusalVerdict(refusal({ kind: "auth", account: "a" }), [{ account: "a", usage: full }], SOON)).toBe("answered");
    expect(refusalVerdict(refusal({ kind: "auth", account: "a" }), [{ account: "a", usage: full, needsReauth: true }], SOON)).toBe("standing");
    expect(refusalVerdict(refusal({ kind: "entitlement", account: "a" }), [{ account: "a", usage: room }], SOON)).toBe("standing");
    expect(refusalVerdict(refusal({ kind: "limit", account: "gone" }), [{ account: "a", usage: room }], SOON)).toBe("gone");
    expect(refusalVerdict(refusal({ kind: "limit", account: "a" }), [], SOON)).toBe("standing");
});

// An admin's allowance (Cursor's team spend limit) is one the refused account's own reading does not measure.
test("an allowance no reading measures stands against its own account's reading, until the provider's own reset", () => {
    const room = at(Date.now() + 60_000, meter({ periodSeconds: WEEK, utilization: 43 }));
    const credit = refusal({ kind: "limit", unmetered: true, at: Date.now(), resetsAt: Math.floor(Date.now() / 1000) + 3_600 });
    expect(refusalVerdict({ ...credit, account: "a" }, [{ account: "a", usage: room }, { account: "b", usage: room }], Date.now())).toBe("standing");
    expect(refusalVerdict(credit, [{ account: "a", usage: room }], Date.now())).toBe("standing");
    expect(refusalVerdict({ ...credit, account: "a", resetsAt: Math.floor(Date.now() / 1000) - 1 }, [{ account: "a", usage: room }], Date.now())).toBe("answered");
    expect(refusalVerdict({ ...credit, resetsAt: undefined }, [{ account: "a", usage: room }], Date.now())).toBe("standing");
});

// 2026-12-03: the early-renewal rule (renewedSince) answered such an allowance too, off the refused account's own windows,
// which say nothing about an admin's credit: one weekly window opening after the refusal read it as renewed.
test("an allowance no reading measures is not answered by its account's own pools renewing early", () => {
    const filed = Date.parse("2026-11-12T20:59:22Z");
    const instant = Date.parse("2026-11-18T14:21:08Z") / 1000;
    const now = Date.parse("2026-11-14T09:00:00Z");
    const renewed = at(
        now - 60_000,
        meter({ periodSeconds: 5 * HOUR, utilization: 36, resetsAt: now / 1000 + 3_600 }),
        meter({ periodSeconds: WEEK, utilization: 30, resetsAt: Math.floor(now / 1000) + 6 * DAY }),
    );
    const credit = refusal({ kind: "limit", account: "a", unmetered: true, at: filed, resetsAt: instant });
    expect(refusalVerdict(credit, [{ account: "a", usage: renewed }], now)).toBe("standing");
    expect(serviceStates([{ account: "a", usage: renewed }], [credit], undefined, now).get("a")).toMatchObject({ kind: "spent", reopensAt: instant });
    // The same refusal of an allowance the windows do measure is over: they renewed.
    expect(refusalVerdict({ ...credit, unmetered: undefined }, [{ account: "a", usage: renewed }], now)).toBe("answered");
});

// 2026-10-19: one routed refusal ("try again at 1:53 PM", filed a day out, as an admin's credit) named no account and
// held all three Codex accounts spent for that day, two free ones reading 0% of their month used among them.
test("a nameless refusal over several accounts is answered on each by its own reading of room since, whatever it named", () => {
    const filed = Date.parse("2026-10-19T13:53:35Z");
    const now = Date.parse("2026-10-20T09:22:10Z");
    const monthly = at(Date.parse("2026-10-20T09:22:03Z"), meter({ periodSeconds: MONTH, label: "Monthly · all models", utilization: 0 }));
    const fiveHour = at(
        Date.parse("2026-10-20T09:22:03Z"),
        meter({ periodSeconds: 5 * HOUR, utilization: 0 }),
        meter({ periodSeconds: WEEK, utilization: 0 }),
    );
    const accounts = [
        { account: "free-1", usage: monthly },
        { account: "free-2", usage: monthly },
        { account: "team", usage: fiveHour },
    ];
    const codex = refusal({ kind: "limit", at: filed, model: "gpt-6.1-sol", resetsAt: Date.parse("2026-10-20T13:53:00Z") / 1000, unmetered: true });
    expect(refusalVerdict(codex, accounts, now)).toBe("answered");
    expect(Object.fromEntries(serviceStates(accounts, [codex], undefined, now))).toEqual({
        "free-1": { kind: "ready", room: 100 },
        "free-2": { kind: "ready", room: 100 },
        team: { kind: "ready", room: 100 },
    });
    // Until each is read with room after it, it stands over that one: the team account read first frees only itself.
    const before = accounts.map((entry) => ({ ...entry, usage: { ...entry.usage, measuredAt: filed - 1 } }));
    expect(refusalVerdict(codex, before, now)).toBe("standing");
    const teamRead = before.map((entry) => (entry.account === "team" ? accounts[2]! : entry));
    expect(Object.fromEntries(serviceStates(teamRead, [codex], undefined, now))).toEqual({
        "free-1": { kind: "spent", reopensAt: Date.parse("2026-10-20T13:53:00Z") / 1000 },
        "free-2": { kind: "spent", reopensAt: Date.parse("2026-10-20T13:53:00Z") / 1000 },
        team: { kind: "ready", room: 100 },
    });
    // And never past the instant the provider named.
    expect(refusalVerdict(codex, before, Date.parse("2026-10-20T13:53:00Z"))).toBe("answered");
});

// Codex's usage endpoint kept reading room while every turn was refused "try again at 3:38 PM": the provider's own
// instant is what ends the refusal, where it is known which account it refused.
test("a spent allowance with the provider's own reset stands until that instant, whatever a later reading says", () => {
    const room = at(2_000, meter({ periodSeconds: 5 * HOUR, utilization: 0 }));
    const until = { kind: "limit", resetsAt: 10 } as const;
    expect(refusalVerdict(refusal({ ...until, account: "a" }), [{ account: "a", usage: room }], 9_999)).toBe("standing");
    expect(refusalVerdict(refusal({ ...until, account: "a" }), [{ account: "a", usage: room }], 10_000)).toBe("answered");
    // A routed refusal names no account, but with one account there is no doubt whose it was.
    expect(refusalVerdict(refusal(until), [{ account: "a", usage: room }], 9_999)).toBe("standing");
    // Over several, nothing says which one refused, so on each it is that account's own reading of room since that answers it.
    expect(refusalVerdict(refusal(until), [{ account: "a", usage: room }, { account: "b", usage: room }], 9_999)).toBe("answered");
    const stale = at(500, meter({ periodSeconds: 5 * HOUR, utilization: 0 }));
    expect(refusalVerdict(refusal(until), [{ account: "a", usage: room }, { account: "b", usage: stale }], 9_999)).toBe("standing");
    // Spent until the instant the provider named, not the pool's own reset.
    expect(serviceStates([{ account: "a", usage: room }], [refusal({ ...until, account: "a" })], undefined, 9_999).get("a")).toEqual({
        kind: "spent",
        reopensAt: 10,
    });
});

// 2026-10-20: a spent allowance the provider gave no instant for stood past the reset of the pool it was refused in, the
// "back at" every surface showed, until the next reading landed (up to the daemon's 15-minute idle sweep).
test("a spent allowance with no instant named is stamped with its pool's reset, and ends there everywhere at once", () => {
    const reset = 10;
    const filling = at(
        500,
        meter({ periodSeconds: 5 * HOUR, utilization: 96, resetsAt: reset }),
        meter({ periodSeconds: WEEK, utilization: 40, resetsAt: 900 }),
    );
    const accounts = [{ account: "a", usage: filling }];
    const spent = refusal({ kind: "limit", account: "a", model: "gpt-6.1-sol" });
    expect(refusedPoolReset(spent, accounts)).toBe(reset);
    const filed = { ...spent, poolResetsAt: reset };
    expect(refusalVerdict(filed, accounts, reset * 1000 - 1)).toBe("standing");
    expect(serviceStates(accounts, [filed], undefined, reset * 1000 - 1).get("a")).toEqual({ kind: "spent", reopensAt: reset });
    expect(refusalVerdict(filed, accounts, reset * 1000)).toBe("answered");
    // Even once the reading has lapsed that pool, so the weekly one binds: the stamp, not the reading, says when.
    const lapsed = at(
        500,
        meter({ periodSeconds: 5 * HOUR, utilization: 0, lapsedAt: reset }),
        meter({ periodSeconds: WEEK, utilization: 40, resetsAt: 900 }),
    );
    expect(refusedPoolReset(spent, [{ account: "a", usage: lapsed }])).toBe(900);
    expect(refusalVerdict(filed, [{ account: "a", usage: lapsed }], reset * 1000)).toBe("answered");
    expect(serviceStates([{ account: "a", usage: lapsed }], [filed], undefined, reset * 1000).get("a")).toEqual({
        kind: "ready",
        room: 60,
        renewsAt: 900,
    });
});

// 2026-10-21: Claude refused at 5h 98% and weekly 97% (rounded) with no time named, so the refusal was stamped with the
// five-hour reset, the fullest pool then. Once that window reopened the weekly pool read 100, and the passed stamp ended
// the refusal anyway: a rounded 100 is no proof of empty, so the account read ready with no room and every turn let
// through was refused again. A stamp ends the refusal where nothing read since says otherwise, never over a reading.
test("a stamped reset ends a refusal only where no reading since it says the pool is still at the line", () => {
    const fiveHourReset = 1_800_000_000;
    const weeklyReset = 1_800_259_200;
    const refusedIn = at(
        1_799_989_000_000,
        meter({ periodSeconds: 5 * HOUR, utilization: 98, rounded: true, resetsAt: fiveHourReset }),
        meter({ periodSeconds: WEEK, utilization: 97, rounded: true, resetsAt: weeklyReset }),
    );
    const spent = refusal({ kind: "limit", account: "a", at: 1_799_990_000_000 });
    expect(refusedPoolReset(spent, [{ account: "a", usage: refusedIn }])).toBe(fiveHourReset);
    const stamped = { ...spent, poolResetsAt: fiveHourReset };
    const now = (fiveHourReset + 700) * 1000;
    const weeklyFull = at(
        (fiveHourReset + 600) * 1000,
        meter({ periodSeconds: 5 * HOUR, utilization: 4, rounded: true, resetsAt: fiveHourReset + 18_000 }),
        meter({ periodSeconds: WEEK, utilization: 100, rounded: true, resetsAt: weeklyReset }),
    );
    const unstampedVerdict = serviceStates([{ account: "a", usage: weeklyFull }], [spent], undefined, now).get("a");
    expect(unstampedVerdict).toEqual({ kind: "spent", reopensAt: weeklyReset });
    expect(serviceStates([{ account: "a", usage: weeklyFull }], [stamped], undefined, now).get("a")).toEqual(unstampedVerdict);
    expect(fleetCapacity([{ account: "a", usage: weeklyFull }], [stamped], undefined, now)).toMatchObject({ kind: "spent", reopensAt: weeklyReset });
    // Nothing read since the stamp: it ends there. Read with room since: over. The five-hour pool the refusal came in
    // reset 700 s before `now`, so it reads lapsed at the floor and the weekly pool at 97 binds.
    expect(serviceStates([{ account: "a", usage: refusedIn }], [stamped], undefined, now).get("a")).toEqual({
        kind: "ready",
        room: 3,
        renewsAt: weeklyReset,
    });
    const roomSince = at(
        (fiveHourReset + 600) * 1000,
        meter({ periodSeconds: 5 * HOUR, utilization: 4, resetsAt: fiveHourReset + 18_000 }),
        meter({ periodSeconds: WEEK, utilization: 60, resetsAt: weeklyReset }),
    );
    expect(refusalVerdict(stamped, [{ account: "a", usage: roomSince }], now)).toBe("answered");
});

// 2026-12-03: a reading since the stamp outranked it even where it names no pool the refused model spends, so it could
// say nothing of the one the refusal came in. A provider that stops reporting a pool (Google's summary stopped naming
// its Gemini pool, 2026-10-19) brought a Gemini refusal its stamp had ended back with the next reading, spent with no
// reopening, for as long as the ledger believes it.
test("a stamped reset is outranked only by a reading since that measures the pool the refused model spends", () => {
    const reset = 1_800_000_000;
    const thirdParty = meter({
        group: THIRD_PARTY,
        label: "Claude and GPT models",
        periodSeconds: WEEK,
        utilization: 20,
        resetsAt: reset + 3 * DAY,
    });
    const gemini = (utilization: number, resetsAt: number) =>
        meter({ group: GEMINI, label: "Gemini models", periodSeconds: WEEK, utilization, resetsAt });
    const flash = { id: "gemini-3.8-flash-high" };
    const spent = refusal({ kind: "limit", account: "a", model: flash.id, at: (reset - 3_600) * 1000 });
    expect(refusedPoolReset(spent, [{ account: "a", usage: at((reset - 7_200) * 1000, thirdParty, gemini(96, reset)) }])).toBe(reset);
    const stamped = { ...spent, poolResetsAt: reset };
    const now = (reset + 1_800) * 1000;
    const geminiUnnamed: AccountUsage = { ...at((reset + 600) * 1000, thirdParty), uncovered: [flash.id] };
    expect(refusalVerdict(stamped, [{ account: "a", usage: geminiUnnamed }], now)).toBe("answered");
    expect(serviceStates([{ account: "a", usage: geminiUnnamed }], [stamped], flash, now).get("a")).toEqual({ kind: "unknown" });
    // A reading since that does measure it still outranks the stamp, as on 2026-10-21.
    const geminiFull = at((reset + 600) * 1000, thirdParty, gemini(100, reset + 7 * DAY));
    expect(refusalVerdict(stamped, [{ account: "a", usage: geminiFull }], now)).toBe("standing");
});

test("the stamp is the refused account's pool, or the soonest of any where the refusal named none", () => {
    const soon = at(500, meter({ periodSeconds: 5 * HOUR, utilization: 96, resetsAt: 10 }));
    const later = at(500, meter({ periodSeconds: 5 * HOUR, utilization: 96, resetsAt: 50 }));
    const accounts = [{ account: "b", usage: later }, { account: "a", usage: soon }];
    expect(refusedPoolReset(refusal({ kind: "limit" }), accounts)).toBe(10);
    expect(refusedPoolReset(refusal({ kind: "limit", account: "b" }), accounts)).toBe(50);
    // The pool the model spends, not the account's fullest.
    const opus = at(
        500,
        meter({ periodSeconds: 5 * HOUR, utilization: 20, resetsAt: 10 }),
        meter({ periodSeconds: WEEK, label: "Opus", utilization: 99, resetsAt: 70, gates: { models: ["Opus"] } }),
    );
    expect(refusedPoolReset(refusal({ kind: "limit", model: "claude-opus-4-6" }), [{ account: "a", usage: opus }])).toBe(70);
    expect(refusedPoolReset(refusal({ kind: "limit", model: "claude-haiku-4-5" }), [{ account: "a", usage: opus }])).toBe(10);
});

test("nothing is stamped where a pool's reset cannot speak for the refusal", () => {
    const reopening = at(500, meter({ periodSeconds: 5 * HOUR, utilization: 96, resetsAt: 10 }));
    // A reading older than the window it was refused in: that reset was over before the refusal came.
    expect(refusedPoolReset(refusal({ kind: "limit", at: 20_000 }), [{ account: "a", usage: reopening }])).toBeUndefined();
    expect(refusedPoolReset(refusal({ kind: "limit" }), [{ account: "a", usage: at(500, meter({ periodSeconds: MONTH, utilization: 96 })) }])).toBeUndefined();
    expect(refusedPoolReset(refusal({ kind: "limit" }), [{ account: "a" }])).toBeUndefined();
    expect(refusedPoolReset(refusal({ kind: "limit", account: "gone" }), [{ account: "a", usage: reopening }])).toBeUndefined();
    // The provider's own instant, an allowance no reading measures, a person's mark, and any refusal but a spent allowance.
    expect(refusedPoolReset(refusal({ kind: "limit", resetsAt: 5 }), [{ account: "a", usage: reopening }])).toBeUndefined();
    expect(refusedPoolReset(refusal({ kind: "limit", unmetered: true }), [{ account: "a", usage: reopening }])).toBeUndefined();
    expect(refusedPoolReset(refusal({ kind: "limit", byHand: true }), [{ account: "a", usage: reopening }])).toBeUndefined();
    expect(refusedPoolReset(refusal({ kind: "entitlement" }), [{ account: "a", usage: reopening }])).toBeUndefined();
    // And a refusal filed unstamped keeps standing until a reading answers it, as before.
    expect(refusalVerdict(refusal({ kind: "limit", account: "a" }), [{ account: "a", usage: reopening }], 9e12)).toBe("standing");
});

test("a provider's accounts are judged together: a standing refusal lands only on the account it names", () => {
    const room = at(500, meter({ periodSeconds: 5 * HOUR, utilization: 40 }));
    const states = serviceStates([{ account: "a", usage: room }, { account: "b", usage: room }], [refusal({ kind: "entitlement", account: "a" })], undefined, SOON);
    expect(Object.fromEntries(states)).toEqual({ a: { kind: "blocked", fix: "admin", reason: "no." }, b: { kind: "ready", room: 60 } });
    const answered = serviceStates(
        [{ account: "a", usage: at(2_000, meter({ periodSeconds: 5 * HOUR, utilization: 40 })) }],
        [refusal({ kind: "limit", account: "a" })],
        undefined,
        SOON,
    );
    expect(answered.get("a")).toEqual({ kind: "ready", room: 60 });
});

// The provider's last refusal moves on to whichever account says no next; an account's own refusal on file stays true of
// it. A pool Anthropic reads at a rounded 100 is only proven empty by that refusal.
test("each account answers to the newest refusal on file that still stands over it", () => {
    const line = at(5_000, meter({ periodSeconds: WEEK, utilization: 100, rounded: true, resetsAt: 20 }));
    // Read before its sign-in was refused, so nothing has answered that refusal yet.
    const room = at(2_000, meter({ periodSeconds: WEEK, utilization: 30 }));
    const own = refusal({ kind: "limit", account: "a", resetsAt: 20, at: 1_000 });
    const elsewhere = refusal({ kind: "auth", account: "b", at: 3_000 });
    const accounts = [
        { account: "a", usage: line },
        { account: "b", usage: room },
    ];
    expect(Object.fromEntries(serviceStates(accounts, [elsewhere, own], undefined, 9_999))).toEqual({
        a: { kind: "spent", reopensAt: 20 },
        b: { kind: "blocked", fix: "reconnect", reason: "no." },
    });
    // Only the provider's last one: the first account is back at the line, no room but not proven spent.
    expect(serviceStates(accounts, [elsewhere], undefined, 9_999).get("a")).toEqual({ kind: "ready", room: 0, renewsAt: 20 });
    // Past the instant the provider named, its refusal is over, and so is the window the reading at the line was taken
    // in, which reset at that same instant: nothing measures the account until it is read again.
    expect(serviceStates(accounts, [elsewhere, own], undefined, 20_000).get("a")).toEqual({ kind: "unknown" });
    // A newer refusal on the same account outranks the older one.
    const revoked = refusal({ kind: "auth", account: "a", at: 6_000 });
    expect(serviceStates(accounts, [own, revoked], undefined, 9_999).get("a")).toEqual({ kind: "blocked", fix: "reconnect", reason: "no." });
});

test("a reading answers a spent allowance only in the pool the refused model spends", () => {
    const pools = (claude: number, gemini: number): AccountUsage =>
        at(
            2_000,
            meter({ group: THIRD_PARTY, label: "Claude and GPT models", periodSeconds: WEEK, utilization: claude }),
            meter({ group: GEMINI, label: "Gemini models", periodSeconds: WEEK, utilization: gemini }),
        );
    const flash = refusal({ kind: "limit", account: "a", model: "gemini-3.8-flash-high" });
    // Claude spent, Gemini open: room where Flash spends answers it, the full Claude pool notwithstanding.
    expect(refusalVerdict(flash, [{ account: "a", usage: pools(100, 40) }], SOON)).toBe("answered");
    // Claude open, Gemini full: room in a pool Flash never spends answers nothing.
    expect(refusalVerdict(flash, [{ account: "a", usage: pools(0, 100) }], SOON)).toBe("standing");
});

// 2026-11-08 (ci-fix-intentic-42395805126-attempt2): the translator tried five of 31 Google accounts per send, all
// spent, and never the one with room. Each refusal, filed under no account, pinned every account full until the re-read
// it forced landed seconds later, and that one account's reading then answered it for all 31: Opus and Flash each read
// 0% and then 100% again while every turn on them was refused, and both were never spent at once.
test("refusals naming their accounts hold a 31-account Google fleet steady across the re-read they force", () => {
    const refusedAt = Date.parse("2026-11-08T11:11:45Z");
    const reread = refusedAt + 5_000;
    const opusBack = Date.parse("2026-11-14T12:04:18Z") / 1000;
    const flashBack = Date.parse("2026-11-14T20:05:20Z") / 1000;
    const pools = (measuredAt: number, claude: number, gemini: number): AccountUsage =>
        at(
            measuredAt,
            meter({ group: THIRD_PARTY, label: "Claude and GPT models", periodSeconds: WEEK, utilization: claude, resetsAt: opusBack }),
            meter({ group: GEMINI, label: "Gemini models", periodSeconds: WEEK, utilization: gemini, resetsAt: flashBack }),
        );
    const tried = Array.from({ length: 10 }, (_, index) => `tried-${index}`);
    const untried = Array.from({ length: 19 }, (_, index) => `untried-${index}`);
    const fleet = (measuredAt: number): ServiceFacts[] => [
        ...[...tried, ...untried].map((account) => ({ account, usage: pools(measuredAt, 100, 100) })),
        { account: "radarsuspam6", usage: pools(measuredAt, 100, 99.61) },
        { account: "svichita09", usage: pools(measuredAt, 0, 19.42) },
    ];
    const refused = tried.flatMap((account) => [
        refusal({ kind: "limit", account, at: refusedAt, model: "claude-opus-4-6-thinking", resetsAt: opusBack }),
        refusal({ kind: "limit", account, at: refusedAt, model: "gemini-3.8-flash-high", resetsAt: flashBack }),
    ]);
    const opus = { id: "claude-opus-4-6-thinking" };
    const flash = { id: "gemini-3.8-flash-high" };
    for (const accounts of [fleet(refusedAt - 30_000), fleet(reread)]) {
        expect(fleetCapacity(accounts, refused, opus, reread)).toMatchObject({ kind: "serving", serving: 1, accounts: 31 });
        expect(fleetCapacity(accounts, refused, flash, reread)).toMatchObject({ kind: "serving", serving: 2, accounts: 31 });
        const states = serviceStates(accounts, refused, opus, reread);
        expect(states.get("tried-0")).toEqual({ kind: "spent", reopensAt: opusBack, pool: "Claude and GPT models" });
        expect(states.get("svichita09")).toEqual({ kind: "ready", room: 100, renewsAt: opusBack });
    }
    // The same refusal filed under no account is answered on each account by its own reading alone: the account with
    // room frees itself, never one whose reading since says nothing.
    const nameless = refusal({ kind: "limit", at: refusedAt, model: "claude-opus-4-6-thinking", resetsAt: opusBack });
    const onlyOneRead = fleet(refusedAt - 30_000).map((facts) => (facts.account === "svichita09" ? { ...facts, usage: pools(reread, 0, 19.42) } : facts));
    const states = serviceStates([...onlyOneRead, { account: "unread" }], [nameless], opus, reread);
    expect(states.get("svichita09")).toEqual({ kind: "ready", room: 100, renewsAt: opusBack });
    expect(states.get("unread")).toMatchObject({ kind: "spent", reopensAt: opusBack });
});

// The translator's per-model benches are the provider's refusals of each account it tried, with the provider's instant:
// read as such, the same fleet holds without a refusal on file, and a bench on one model leaves the account's others.
test("a translator's per-model bench holds its account spent on that model alone, until the provider's instant", () => {
    const opusBack = Date.parse("2026-11-14T12:03:41Z") / 1000;
    const now = Date.parse("2026-11-08T11:12:00Z");
    const room = at(
        now - 1_000,
        meter({ group: THIRD_PARTY, label: "Claude and GPT models", periodSeconds: WEEK, utilization: 0 }),
        meter({ group: GEMINI, label: "Gemini models", periodSeconds: WEEK, utilization: 20 }),
    );
    const benched: ServiceFacts = { account: "a", usage: room, cooldowns: [{ model: "claude-opus-4-6-thinking", until: opusBack }] };
    const accounts = [benched, { account: "b", usage: room }];
    // A reading with room taken after the bench answers nothing: the provider named when.
    expect(serviceStates(accounts, [], { id: "claude-opus-4-6-thinking" }, now).get("a")).toEqual({
        kind: "spent",
        reopensAt: opusBack,
        pool: "Claude and GPT models",
    });
    expect(serviceStates(accounts, [], { id: "gemini-3.8-flash-high" }, now).get("a")).toEqual({ kind: "ready", room: 80 });
    expect(fleetCapacity(accounts, [], { id: "claude-opus-4-6-thinking" }, now)).toMatchObject({ kind: "serving", serving: 1, accounts: 2 });
    // Past the instant it is over, and the reading speaks alone.
    expect(serviceStates(accounts, [], { id: "claude-opus-4-6-thinking" }, opusBack * 1000).get("a")).toEqual({ kind: "ready", room: 100 });
    // A revoked sign-in filed since is the account's newer word.
    expect(serviceStates(accounts, [refusal({ kind: "auth", account: "a", at: now })], { id: "claude-opus-4-6-thinking" }, now).get("a")).toMatchObject({
        kind: "blocked",
        fix: "reconnect",
    });
});

test("Google's disabled models stay off the account's plan when it has no quota reading", () => {
    const now = Date.parse("2026-12-06T22:00:00Z");
    const facts: ServiceFacts = { account: "free", usage: { groups: [], measuredAt: now, unavailableModels: { models: ["claude", "gpt"] } } };
    expect(serviceStates([facts], [], { id: "claude-opus-5-5" }, now).get("free")).toMatchObject({ kind: "blocked", fix: "plan" });
    expect(serviceStates([facts], [], { id: "gemini-4-hydrogen" }, now).get("free")).toEqual({ kind: "unknown" });
});

// 2026-12-18: one agent's turn on `paper-volcano-eap`, an image model Google had retired, was refused on five accounts.
test("a model the provider retired is nobody's to serve, and its refusal is no allowance of the account's", () => {
    const now = Date.parse("2026-12-24T14:00:00Z");
    const reset = now / 1_000 + 80_000;
    const read: AccountUsage = {
        ...at(now, meter({ group: GEMINI, periodSeconds: WEEK, utilization: 40, resetsAt: now / 1_000 + WEEK })),
        retiredModels: ["paper-volcano-eap", "gemini-2.5-flash"],
    };
    const volcano = refusal({ kind: "limit", account: "a", at: now - DAY * 1_000, model: "paper-volcano-eap", resetsAt: reset });
    expect(windowsOf(judgedReading(read, [volcano])).map((entry) => entry.id)).toEqual(["gemini:7d"]);
    // Where the provider has not said so, the refusal still stands as that model's own.
    const { retiredModels: _retired, ...unsaid } = read;
    expect(windowsOf(judgedReading(unsaid, [volcano])).map((entry) => entry.id)).toEqual(["gemini:7d", "refused:paper-volcano-eap"]);

    const state = (id: string) => serviceStates([{ account: "a", usage: read }], [volcano], { id }, now).get("a");
    expect(state("paper-volcano-eap")).toMatchObject({ kind: "blocked", fix: "plan" });
    // By exact id: the words of a retired model run through a live one's name too.
    expect(state("gemini-2.5-flash")).toMatchObject({ kind: "blocked", fix: "plan" });
    expect(state("gemini-2.5-flash-lite")).toMatchObject({ kind: "ready" });

    // Refused in the pool the reading does publish, it still proves that pool full for every model it gates.
    const inPool = refusal({ kind: "limit", account: "a", at: now + 1, model: "gemini-2.5-flash", resetsAt: reset, pool: "gemini:7d" });
    expect(windowById(judgedReading(read, [inPool]), "gemini:7d")).toMatchObject({ utilization: 100, resetsAt: reset });
});

test("an unnamed turn takes the most room, then an unmeasured account, then a spent one, and a blocked one only when that is all", () => {
    const entry = (id: string, state: AccountState) => ({ id, state });
    const blocked: AccountState = { kind: "blocked", fix: "admin", reason: "no seat" };
    expect(preferredAccount([entry("seatless", blocked), entry("spent", { kind: "spent" }), entry("low", { kind: "ready", room: 5 }), entry("high", { kind: "ready", room: 60 })])?.id).toBe("high");
    expect(preferredAccount([entry("seatless", blocked), entry("spent", { kind: "spent" }), entry("unread", { kind: "unknown" })])?.id).toBe("unread");
    expect(preferredAccount([entry("seatless", blocked), entry("spent", { kind: "spent" })])?.id).toBe("spent");
    expect(preferredAccount([entry("seatless", blocked), entry("other", blocked)])?.id).toBe("seatless");
    expect(preferredAccount([entry("first", { kind: "ready", room: 60 }), entry("second", { kind: "ready", room: 60 })])?.id).toBe("first");
    expect(bestWithRoom([entry("seatless", blocked), entry("unread", { kind: "unknown" })])).toBeUndefined();
    expect(bestWithRoom([entry("low", { kind: "ready", room: 5 }), entry("high", { kind: "ready", room: 60 })])?.id).toBe("high");
});

/* 2026-11-17: Claude's Ultra plan meters no five-hour window. One account had 70 weekly points left renewing in six days,
   the other 40 renewing in ten hours, and the most-room pick spent the first while the second's reset unspent. */
test("between accounts with room, the one whose allowance renews first wins, unless it is nearly out", () => {
    const entry = (id: string, state: AccountState) => ({ id, state });
    const now = 1_800_000_000;
    const later = entry("later", { kind: "ready", room: 70, renewsAt: now + 144 * 3_600 });
    const sooner = entry("sooner", { kind: "ready", room: 40, renewsAt: now + 10 * 3_600 });
    expect(preferredAccount([later, sooner])?.id).toBe("sooner");
    expect(bestWithRoom([later, sooner])?.id).toBe("sooner");
    // Nearly out, it ranks after every account with more, however soon it renews; among those, room decides.
    const nearlyOut = entry("nearly-out", { kind: "ready", room: NEARLY_OUT_ROOM, renewsAt: now + 3_600 });
    expect(preferredAccount([nearlyOut, later])?.id).toBe("later");
    expect(preferredAccount([nearlyOut, entry("lower", { kind: "ready", room: 4, renewsAt: now })])?.id).toBe("nearly-out");
    // A reset nobody published never outranks a known one; between two unknown, room decides as before.
    expect(preferredAccount([entry("unknown", { kind: "ready", room: 90 }), sooner])?.id).toBe("sooner");
    expect(preferredAccount([entry("a", { kind: "ready", room: 50 }), entry("b", { kind: "ready", room: 60 })])?.id).toBe("b");
    // The same moment: room decides.
    expect(preferredAccount([sooner, entry("roomier", { kind: "ready", room: 80, renewsAt: now + 10 * 3_600 })])?.id).toBe("roomier");
});

test("an allowance renews when the longest pool the turn spends resets, never when a five-hour one does", () => {
    const now = 1_800_000_000;
    const weekly = (utilization: number, resetsAt: number): UsageWindow => ({ id: "plan:7d", periodSeconds: WEEK, utilization, resetsAt, gates: "all" });
    const fiveHour: UsageWindow = { id: "plan:5h", periodSeconds: 5 * HOUR, utilization: 90, resetsAt: now + 3_600, gates: "all" };
    expect(renewalOf([fiveHour, weekly(40, now + 20 * 3_600)])).toBe(now + 20 * 3_600);
    // Two weekly pools (the whole plan's and Opus's slice): the first of them to reset.
    expect(renewalOf([weekly(40, now + 50 * 3_600), { ...weekly(10, now + 30 * 3_600), id: "plan:7d:opus", gates: { models: ["opus"] } }])).toBe(now + 30 * 3_600);
    // The weekly pool has lapsed (its reset passed, nothing re-read it): what renews is unknown, not the five-hour reset.
    expect(renewalOf([fiveHour, { id: "plan:7d", periodSeconds: WEEK, utilization: 0, gates: "all", lapsedAt: now }])).toBeUndefined();
    // No pool names its length: the first to reset decides.
    expect(renewalOf([{ id: "plan:a", utilization: 10, resetsAt: now + 7_200, gates: "all" }, { id: "plan:b", utilization: 10, resetsAt: now + 3_600, gates: "all" }])).toBe(now + 3_600);
    // The verdict carries it, read off the pools still open.
    expect(
        readingHeadroom(
            at(
                now * 1000,
                meter({ periodSeconds: 5 * HOUR, utilization: 90, resetsAt: now + 3_600 }),
                meter({ periodSeconds: WEEK, utilization: 40, resetsAt: now + 20 * 3_600 }),
            ),
        ),
    ).toEqual({ kind: "ready", room: 10, renewsAt: now + 20 * 3_600 });
});

test("an account at the line is tried after an unmeasured one and before a spent one, and never a move's destination", () => {
    const entry = (id: string, state: AccountState) => ({ id, state });
    const atLine: AccountState = { kind: "ready", room: 0 };
    expect(preferredAccount([entry("line", atLine), entry("low", { kind: "ready", room: 2 })])?.id).toBe("low");
    expect(preferredAccount([entry("line", atLine), entry("unread", { kind: "unknown" })])?.id).toBe("unread");
    expect(preferredAccount([entry("spent", { kind: "spent" }), entry("line", atLine)])?.id).toBe("line");
    // A move lands only on proven room: two accounts at the line would otherwise hand a refused turn back and forth.
    expect(bestWithRoom([entry("line", atLine), entry("spent", { kind: "spent" })])).toBeUndefined();
    expect(bestWithRoom([entry("line", atLine), entry("low", { kind: "ready", room: 2 })])?.id).toBe("low");
});

// The 2026-10-27/28 account: switched off, served for an evening (most room on its reading), switched off again.
test("an account its organisation keeps switching off goes behind every steady one of its tier, never behind a worse tier", () => {
    const entry = (id: string, state: AccountState, flapping?: boolean) => ({ id, state, flapping });
    const flapping = entry("flapping", { kind: "ready", room: 90 }, true);
    expect(preferredAccount([flapping, entry("steady", { kind: "ready", room: 5 })])?.id).toBe("steady");
    expect(bestWithRoom([flapping, entry("steady", { kind: "ready", room: 5 }, false)])?.id).toBe("steady");
    expect(preferredAccount([flapping, entry("unread", { kind: "unknown" }), entry("line", { kind: "ready", room: 0 })])?.id).toBe("flapping");
    expect(bestWithRoom([flapping, entry("line", { kind: "ready", room: 0 })])?.id).toBe("flapping");
    // Among flapping accounts, room decides again.
    expect(preferredAccount([flapping, entry("roomier", { kind: "ready", room: 95 }, true)])?.id).toBe("roomier");
    expect(preferredAccount([entry("off", { kind: "unknown" }, true), entry("on", { kind: "unknown" })])?.id).toBe("on");
});

// A reading covers what its pools gate, and nothing more: a model no pool names is unknown, never covered by the rest.
test("names the served models no pool covers, and none when a pool gates every model", () => {
    const sliced = usage(meter({ group: THIRD_PARTY, periodSeconds: WEEK, utilization: 100 }));
    expect(uncoveredModels(windowsOf(sliced), [{ id: "claude-opus-4-6-thinking" }, { id: "gemini-3.8-flash-high" }, { id: "gpt-oss-120b-medium" }])).toEqual([
        "gemini-3.8-flash-high",
    ]);
    expect(uncoveredModels(windowsOf(usage(meter({ periodSeconds: 5 * HOUR }))), [{ id: "opus" }, { id: "sonnet" }])).toEqual([]);
    // A pool gated `none` is shown, never a cover.
    expect(uncoveredModels(windowsOf(usage(meter({ group: WEB, periodSeconds: WEEK }))), [{ id: "opus" }])).toEqual(["opus"]);
});

// 2026-10-19: Google's summary stopped naming the Gemini pool, and every account read spent off its full Claude pool
// while its Gemini models served.
test("an account whose only named pools are full, with models no pool covers, is unknown rather than spent", () => {
    const thirdPartySpent = meter({ group: THIRD_PARTY, periodSeconds: WEEK, utilization: 100, resetsAt: 9_000 });
    expect(readingHeadroom({ ...usage(thirdPartySpent), uncovered: ["gemini-3.8-flash-high"] })).toEqual({ kind: "unknown" });
    // Without the gap it is the spent account it always was, and a model the full pool gates is spent either way.
    expect(readingHeadroom(usage(thirdPartySpent))).toEqual({ kind: "spent", reopensAt: 9_000, pool: "Claude and GPT models" });
    expect(readingHeadroom({ ...usage(thirdPartySpent), uncovered: ["gemini-3.8-flash-high"] }, { id: "claude-opus-4-6-thinking" })).toEqual({
        kind: "spent",
        reopensAt: 9_000,
        pool: "Claude and GPT models",
    });
    // A full pool gating every model still holds every model, covered or not.
    expect(readingHeadroom({ ...usage(meter({ periodSeconds: WEEK, utilization: 100, resetsAt: 7_000 })), uncovered: ["x"] })).toEqual({
        kind: "spent",
        reopensAt: 7_000,
    });
});

test("a reading contradicted by an answered turn holds that model's full pools at the line, not spent", () => {
    const full = usage(meter({ group: GEMINI, periodSeconds: WEEK, utilization: 100, resetsAt: 9_000 }));
    const contradicted: AccountUsage = { ...full, contradicted: { at: 1, model: "gemini-3.8-flash-high" } };
    expect(readingHeadroom(contradicted, { id: "gemini-3.8-flash-high" })).toEqual({ kind: "ready", room: 0, renewsAt: 9_000 });
    expect(readingHeadroom(contradicted)).toEqual({ kind: "ready", room: 0, renewsAt: 9_000 });
    // Another family's pool is not what the turn proved anything about.
    const other: AccountUsage = { ...full, contradicted: { at: 1, model: "claude-opus-4-6-thinking" } };
    expect(readingHeadroom(other, { id: "gemini-3.8-flash-high" })).toEqual({ kind: "spent", reopensAt: 9_000, pool: "Gemini models" });
});

// 2026-12-13: a turn answered on a spent plan with paid credits behind it may have been billed to them, and credits are
// the owner's to spend, never room: the pool stays spent.
test("a contradiction on a reading that holds paid credits leaves the full pool spent", () => {
    const full = usage(meter({ periodSeconds: 5 * HOUR, utilization: 100, resetsAt: 9_000 }));
    const credited: AccountUsage = { ...full, contradicted: { at: 1, model: "gpt-5.5" }, paidCredits: true };
    expect(readingHeadroom(credited, { id: "gpt-5.5" })).toEqual({ kind: "spent", reopensAt: 9_000 });
    expect(readingHeadroom({ ...full, paidCredits: true })).toEqual({ kind: "spent", reopensAt: 9_000 });
});

// 2026-12-03: the contradiction outranked every refusal laid on the reading, a newer one too, so an account refused after
// a turn went through on it read at the line, ready to be tried, until a new reading landed: each turn placed on it was
// refused again. The provider's refusal since is its newer word on the pool, and proves it empty (pinnedFull).
test("a limit refusal filed after a reading's contradiction holds the pool it pins spent, over the contradiction", () => {
    const flash = { id: "gemini-3.8-flash-high" };
    const contradicted: AccountUsage = {
        ...at(
            1_000,
            meter({ group: GEMINI, periodSeconds: WEEK, utilization: 100, resetsAt: 9_000 }),
            meter({ group: THIRD_PARTY, periodSeconds: WEEK, utilization: 30, resetsAt: 9_000 }),
        ),
        contradicted: { at: 2_000, model: flash.id },
    };
    const accounts = [{ account: "a", usage: contradicted }];
    const refusedSince = refusal({ kind: "limit", account: "a", model: flash.id, at: 3_000 });
    expect(serviceStates(accounts, [refusedSince], flash, SOON).get("a")).toEqual({ kind: "spent", reopensAt: 9_000, pool: "Gemini models" });
    // A refusal resolved to a pool of its own is the same newer word.
    const ownPool = { ...refusedSince, resetsAt: 9_500, poolUnpublished: true as const };
    expect(serviceStates(accounts, [ownPool], flash, SOON).get("a")).toMatchObject({ kind: "spent", reopensAt: 9_500 });
    // One filed before the turn went through is the older word, and the contradiction holds the pool at the line.
    const refusedBefore = refusal({ kind: "limit", account: "a", model: flash.id, at: 1_500 });
    expect(serviceStates(accounts, [refusedBefore], flash, SOON).get("a")).toEqual({ kind: "ready", room: 0, renewsAt: 9_000 });
    // A newer refusal of another family's pool says nothing of Gemini's, and the contradiction still holds it at the line.
    const claudeSince = refusal({ kind: "limit", account: "a", model: "claude-opus-4-6-thinking", at: 3_000 });
    expect(serviceStates(accounts, [claudeSince], flash, SOON).get("a")).toEqual({ kind: "ready", room: 0, renewsAt: 9_000 });
});

// 2026-12-25: Kimi refused on its month while the reading measured only five hours at 75%. That room answered each refusal
// within a second of it, and the held turn was re-run into the same refusal every few seconds.
test("a refusal that names its pool by length is answered only by a reading of a pool that long", () => {
    const MONTH = 30 * 86_400;
    const model = { id: "kimi-k3.1-pro" };
    const monthly = refusal({ kind: "limit", account: "a", model: model.id, at: 1_000, poolPeriodSeconds: MONTH });
    const fiveHours = meter({ group: PLAN, periodSeconds: 18_000, utilization: 75, resetsAt: 9_000 });
    const month = (utilization: number, periodSeconds = MONTH) => meter({ group: PLAN, periodSeconds, utilization, resetsAt: 90_000 });
    const stateWith = (...meters: MeterSpec[]) => serviceStates([{ account: "a", usage: at(2_000, ...meters) }], [monthly], model, SOON).get("a");
    // No month in the reading: it says nothing of the refusal, and the five hours' reset is not when it ends.
    expect(stateWith(fiveHours)?.kind).toBe("spent");
    expect(stateWith(fiveHours)).not.toMatchObject({ reopensAt: 9_000 });
    expect(refusedPoolReset(monthly, [{ account: "a", usage: at(500, fiveHours) }])).toBeUndefined();
    // The month itself, of whatever 28 to 31 days the provider states: full it stands, and with room it is over.
    expect(refusedPoolReset(monthly, [{ account: "a", usage: at(500, fiveHours, month(60)) }])).toBe(90_000);
    expect(stateWith(fiveHours, month(100))).toMatchObject({ kind: "spent", reopensAt: 90_000 });
    expect(stateWith(fiveHours, month(40, 31 * 86_400))?.kind).toBe("ready");
    // A window whose length nothing states may be the one named.
    expect(stateWith(meter({ group: PLAN, utilization: 40, resetsAt: 9_000 }))?.kind).toBe("ready");
});

test("a pool the provider stopped reporting is dropped once its window closes, not kept at a floor", () => {
    const missing = meter({ group: GEMINI, label: "Gemini models", periodSeconds: WEEK, utilization: 60, resetsAt: 1_000, missingSince: 500 });
    const live = meter({ group: THIRD_PARTY, label: "Claude and GPT models", periodSeconds: WEEK, utilization: 20, resetsAt: 9_000 });
    const reading = usage(missing, live);
    expect(windowsOf(usageAt(reading, 2_000_000)).map((entry) => entry.id)).toEqual(["3p:7d"]);
    expect(usageAt(reading, 900_000)).toBe(reading);
});

// The one rule the daemon's verdict and the editor's live re-reading both judge a standing refusal by (2026-10-20: the
// editor drew "spent until 19:55", the pinned pool's own reset, over a daemon verdict of 15:53).
test("a standing refusal pins the pool its model spends, reopening when the provider said, for every surface alike", () => {
    // Read before the refusal: nothing since says which pool its instant belongs to (refusedInstant).
    const reading = at(
        500,
        meter({ periodSeconds: 5 * HOUR, utilization: 0, resetsAt: 20_000 }),
        meter({ periodSeconds: WEEK, utilization: 0, resetsAt: 600_000 }),
    );
    const said = refusal({ kind: "limit", model: "gpt-6.1-sol", resetsAt: 9_000 });
    expect(windowsOf(judgedReading(reading, [said])).map((entry) => [entry.id, entry.utilization, entry.resetsAt])).toEqual([
        ["plan:7d", 0, 600_000],
        ["plan:5h", 100, 9_000],
    ]);
    expect(serviceState({ account: "a", usage: reading }, [said], undefined, 0)).toEqual({ kind: "spent", reopensAt: 9_000 });
    // Where it named no instant, the pinned pool keeps its own reset, and that is when it reopens.
    expect(serviceState({ account: "a", usage: reading }, [{ ...said, resetsAt: undefined }], undefined, 0)).toEqual({ kind: "spent", reopensAt: 20_000 });
    // No reading at all (a plan that publishes none): the refusal is a pool of its own, for its own model and no other's.
    expect(windowsOf(judgedReading(undefined, [said]))).toEqual([
        { id: "refused:gpt-6.1-sol", label: "GPT 6.1 Sol", utilization: 100, gates: { models: ["gpt-6.1-sol"] }, resetsAt: 9_000 },
    ]);
    expect(serviceState({ account: "a" }, [said], undefined, 0)).toEqual({ kind: "spent", reopensAt: 9_000, pool: "GPT 6.1 Sol" });
    expect(serviceState({ account: "a" }, [said], { id: "gpt-6-luna" }, 0)).toEqual({ kind: "unknown" });
});

// 2026-11-14: Codex refused GPT 6.1 Sol on 11-12 naming a reset of 11-18 14:21, which neither polled window had (five-hour
// 11-14, weekly 11-20, both mostly free). Pinned on the weekly window, which gates every model, it held every Codex model
// at the door for four days, and only a turn could have answered it.
test("a refusal's instant is judged against the pools a reading since publishes: theirs, a renewed one's, or a pool of its own", () => {
    const filed = Date.parse("2026-11-12T20:59:22Z");
    const instant = Date.parse("2026-11-18T14:21:08Z") / 1000;
    const now = Date.parse("2026-11-14T09:00:00Z");
    const sol = refusal({ kind: "limit", account: "a", model: "gpt-6.1-sol", resetsAt: instant, at: filed });
    const codex = (weekly: number, utilization = 30) =>
        at(
            now - 60_000,
            meter({ periodSeconds: 5 * HOUR, utilization: 36, resetsAt: now / 1000 + 3_600 }),
            meter({ periodSeconds: WEEK, utilization, resetsAt: weekly }),
        );

    // The weekly window resets at the instant the provider named: the refusal is that window's, and stands until then.
    const same = codex(instant + 60);
    expect(refusedInstant(sol, same)).toBe("published");
    expect(refusalVerdict(sol, [{ account: "a", usage: same }], now)).toBe("standing");
    expect(serviceState({ account: "a", usage: same }, [sol], { id: "gpt-6-luna" }, now)).toEqual({ kind: "spent", reopensAt: instant });

    // The weekly window opened after the refusal was filed, with room: the allowance was renewed early, and it is over.
    const renewed = codex(Math.floor(now / 1000) + 6 * DAY);
    expect(refusedInstant(sol, renewed)).toBe("renewed");
    expect(refusalVerdict(sol, [{ account: "a", usage: renewed }], now)).toBe("answered");
    expect(serviceStates([{ account: "a", usage: renewed }], [sol], { id: "gpt-6.1-sol" }, now).get("a")).toEqual({
        kind: "ready",
        room: 64,
        renewsAt: Math.floor(now / 1000) + 6 * DAY,
    });
    // Renewed but already spent again: still held, by the window itself.
    expect(refusedInstant(sol, codex(Math.floor(now / 1000) + 6 * DAY, 100))).toBe("unpublished");

    // The weekly window opened before the refusal and resets elsewhere: the refusal is a pool the reading does not name.
    // It holds Sol alone, until its instant; Luna and every other model keep the room both windows show.
    const unnamed = codex(Math.floor(filed / 1000) + 5 * DAY);
    expect(refusedInstant(sol, unnamed)).toBe("unpublished");
    expect(refusalVerdict(sol, [{ account: "a", usage: unnamed }], now)).toBe("standing");
    expect(serviceState({ account: "a", usage: unnamed }, [sol], { id: "gpt-6.1-sol" }, now)).toEqual({
        kind: "spent",
        reopensAt: instant,
        pool: "GPT 6.1 Sol",
    });
    expect(serviceState({ account: "a", usage: unnamed }, [sol], { id: "gpt-6-luna" }, now)).toEqual({
        kind: "ready",
        room: 64,
        renewsAt: Math.floor(filed / 1000) + 5 * DAY,
    });
    expect(serviceState({ account: "a", usage: unnamed }, [sol], undefined, now)).toEqual({
        kind: "ready",
        room: 64,
        renewsAt: Math.floor(filed / 1000) + 5 * DAY,
    });

    // Nothing read since the refusal, or a pool with no reset to judge by: the instant outranks, on the pool the model spends.
    expect(refusedInstant(sol, { ...unnamed, measuredAt: filed - 1 })).toBe("unjudged");
    expect(refusedInstant(sol, at(now, meter({ periodSeconds: 5 * HOUR, utilization: 36 }), meter({ periodSeconds: WEEK, utilization: 30 })))).toBe("unjudged");
    expect(serviceState({ account: "a", usage: { ...unnamed, measuredAt: filed - 1 } }, [sol], { id: "gpt-6-luna" }, now)).toMatchObject({ kind: "spent" });
});

// 2026-11-19: which pool a refusal's instant belongs to is resolved once, by the ledger as it files the refusal, from the
// reading beside it (refusedPoolOf), and every judgement after reads that stamp. Re-inferring it on each judgement from
// whatever reading it held was rejected: a reading taken once the pool had moved said something else.
describe("a spent allowance resolved to its pool as it was filed", () => {
    const filed = Date.parse("2026-11-12T20:59:22Z");
    const instant = Date.parse("2026-11-18T14:21:08Z") / 1000;
    const now = Date.parse("2026-11-14T09:00:00Z");
    const sol = refusal({ kind: "limit", account: "a", model: "gpt-6.1-sol", resetsAt: instant, at: filed });
    const codex = (measuredAt: number, weekly: number, utilization = 30) =>
        at(
            measuredAt,
            meter({ periodSeconds: 5 * HOUR, utilization: 36, resetsAt: Math.floor(measuredAt / 1000) + 3_600 }),
            meter({ periodSeconds: WEEK, utilization, resetsAt: weekly }),
        );
    // The reading beside the refusal as it is filed: taken a minute before it, as a polled one is.
    const filing = (weekly: number) => [{ account: "a", usage: codex(filed - 60_000, weekly) }];
    const since = (weekly: number, utilization = 30) => codex(now - 60_000, weekly, utilization);

    test("is the pool its instant was the reset of, from a reading taken before the refusal that no later judgement could read", () => {
        const accounts = filing(instant + 60);
        expect(refusedPoolOf(sol, accounts)).toEqual({ pool: "plan:7d" });
        // The reading beside it predates the refusal, so judged afterwards it says nothing of the instant.
        expect(refusedInstant(sol, accounts[0]?.usage)).toBe("unjudged");
        expect(stampedRefusal(sol, accounts)).toEqual({ ...sol, pool: "plan:7d" });
    });

    test("pins exactly that pool however far a reading since puts its reset from the instant, where an unstamped one is guessed again", () => {
        const stamped = { ...sol, pool: "plan:7d" };
        // Read since with the weekly reset 40 minutes past the instant: outside the half hour that names one reset.
        const later = since(instant + 40 * 60);
        expect(refusedInstant(sol, later)).toBe("unpublished");
        expect(windowsOf(judgedReading(later, [stamped])).map((entry) => [entry.id, entry.utilization, entry.resetsAt])).toEqual([
            ["plan:7d", 100, instant],
            ["plan:5h", 36, Math.floor(now / 1000) - 60 + 3_600],
        ]);
        expect(refusalVerdict(stamped, [{ account: "a", usage: later }], now)).toBe("standing");
        expect(serviceState({ account: "a", usage: later }, [stamped], { id: "gpt-6-luna" }, now)).toEqual({ kind: "spent", reopensAt: instant });
        // Unstamped, the same reading reads it as a pool of its own, holding Sol alone, as before.
        expect(serviceState({ account: "a", usage: later }, [sol], { id: "gpt-6-luna" }, now)).toEqual({
            kind: "ready",
            room: 64,
            renewsAt: instant + 40 * 60,
        });
        expect(serviceState({ account: "a", usage: later }, [sol], { id: "gpt-6.1-sol" }, now)).toEqual({
            kind: "spent",
            reopensAt: instant,
            pool: "GPT 6.1 Sol",
        });
    });

    test("is a pool of its own where its instant was no published pool's reset, whatever a reading since says", () => {
        const accounts = filing(Math.floor(filed / 1000) + 5 * DAY);
        expect(refusedPoolOf(sol, accounts)).toEqual({ poolUnpublished: true });
        const unpublished = { ...sol, poolUnpublished: true as const };
        // A reading since whose weekly reset happens to fall on the instant: unstamped, the refusal would be read as that
        // window's and hold every model; stamped, it holds Sol alone until its instant.
        const later = since(instant + 60);
        expect(refusedInstant(sol, later)).toBe("published");
        expect(serviceState({ account: "a", usage: later }, [sol], { id: "gpt-6-luna" }, now)).toEqual({ kind: "spent", reopensAt: instant });
        expect(serviceState({ account: "a", usage: later }, [unpublished], { id: "gpt-6-luna" }, now)).toEqual({
            kind: "ready",
            room: 64,
            renewsAt: instant + 60,
        });
        expect(serviceState({ account: "a", usage: later }, [unpublished], { id: "gpt-6.1-sol" }, now)).toEqual({
            kind: "spent",
            reopensAt: instant,
            pool: "GPT 6.1 Sol",
        });
        expect(refusalVerdict(unpublished, [{ account: "a", usage: later }], now)).toBe("standing");
    });

    test("is answered early once its pool has renewed since with room, and not while it is full again or no reading names it", () => {
        const stamped = { ...sol, pool: "plan:7d" };
        const renewedAt = Math.floor(now / 1000) + 6 * DAY;
        expect(refusalVerdict(stamped, [{ account: "a", usage: since(renewedAt) }], now)).toBe("answered");
        expect(serviceStates([{ account: "a", usage: since(renewedAt) }], [stamped], { id: "gpt-6.1-sol" }, now).get("a")).toEqual({
            kind: "ready",
            room: 64,
            renewsAt: renewedAt,
        });
        expect(refusalVerdict(stamped, [{ account: "a", usage: since(renewedAt, 100) }], now)).toBe("standing");
        // A pool the reading no longer names cannot say it renewed: the provider's instant stands.
        expect(refusalVerdict({ ...sol, pool: "plan:7d-retired" }, [{ account: "a", usage: since(renewedAt) }], now)).toBe("standing");
        // A pool of its own is answered as an unstamped one is: every window that could have held it renewed since.
        expect(refusalVerdict({ ...sol, poolUnpublished: true }, [{ account: "a", usage: since(renewedAt) }], now)).toBe("answered");
        expect(refusalVerdict({ ...sol, poolUnpublished: true }, [{ account: "a", usage: since(renewedAt, 100) }], now)).toBe("standing");
    });

    // 2026-12-25: a Claude account refused at 02:01 "until 04:30" was reset by its owner on claude.ai at 02:05. Each reading
    // after said 0% used, and the account read 0% left through three re-measures, three conversations moved off it, until a
    // turn sent there by hand was answered: a five-hour window nobody has spent in publishes no reset, and one that opens
    // right after the refusal could not pass for one opened since.
    describe("whose owner reset it minutes later", () => {
        const refusedAt = Date.parse("2026-12-25T02:01:01Z");
        const reopens = Date.parse("2026-12-25T04:30:00Z") / 1000;
        const week = Date.parse("2026-12-27T03:00:00Z") / 1000;
        const at0206 = Date.parse("2026-12-25T02:06:40Z");
        const opus = { id: "claude-opus-5-6" };
        const claude = (measuredAt: number, session: Partial<MeterSpec>, weekly = 0) =>
            at(measuredAt, meter({ periodSeconds: WEEK, utilization: weekly, resetsAt: week, rounded: true }), meter({ periodSeconds: 5 * HOUR, utilization: 0, rounded: true, ...session }));
        const spent = claude(refusedAt - 15_000, { utilization: 100, resetsAt: reopens }, 70);
        const held = stampedRefusal(refusal({ kind: "limit", account: "a", model: opus.id, resetsAt: reopens, at: refusedAt }), [{ account: "a", usage: spent }]);
        const judged = (reading: AccountUsage) => serviceJudge([{ account: "a", usage: reading }], [held], at0206);
        const stateOn = (reading: AccountUsage) => judged(reading).statesFor(opus).get("a");

        test("is over at the first reading of the closed window, which publishes no reset", () => {
            expect(held.pool).toBe("plan:5h");
            expect(stateOn(spent)).toEqual({ kind: "spent", reopensAt: reopens });
            const reset = claude(Date.parse("2026-12-25T02:05:49Z"), {});
            expect(stateOn(reset)).toEqual({ kind: "ready", room: 100, renewsAt: week });
            // What Usage left draws of it: the session as read, with no refusal laid over it.
            expect(windowFor(judgedReading(reset, judged(reset).standing("a")), "plan:5h")?.utilization).toBe(0);
        });

        test("is over where the next window opened before anything read it closed, however soon after the refusal", () => {
            // Claude counts a window from the ten minutes it opened in, so it can seem to open just before the refusal.
            const reopened = claude(at0206 - 5_000, { utilization: 3, resetsAt: Date.parse("2026-12-25T07:00:00Z") / 1000 });
            expect(stateOn(reopened)).toEqual({ kind: "ready", room: 97, renewsAt: week });
        });

        test("stands while the window it was refused in is the one read, or was read before it", () => {
            // The endpoint showing room in the very window the provider refused: the provider's instant outranks it.
            expect(stateOn(claude(at0206 - 5_000, { utilization: 97, resetsAt: reopens }))).toEqual({ kind: "spent", reopensAt: reopens });
            expect(stateOn(claude(refusedAt - 1, {}))).toEqual({ kind: "spent", reopensAt: reopens });
            // No reset beside some use is a reading that lost its reset, not a closed window.
            expect(stateOn(claude(at0206 - 5_000, { utilization: 40 }))).toEqual({ kind: "spent", reopensAt: reopens });
        });
    });

    test("is the fullest of the pools resetting at its instant, so a model's own slice holds that model alone", () => {
        const weekly = 1_800_000_000;
        const claude = at(
            filed - 60_000,
            meter({ periodSeconds: 5 * HOUR, utilization: 20, resetsAt: Math.floor(filed / 1000) + 3_600 }),
            meter({ periodSeconds: WEEK, utilization: 60, resetsAt: weekly }),
            meter({ periodSeconds: WEEK, label: "Opus", utilization: 100, resetsAt: weekly, gates: { models: ["Opus"] } }),
        );
        const opus = refusal({ kind: "limit", account: "a", model: "claude-opus-5-5", resetsAt: weekly + 120, at: filed });
        expect(refusedPoolOf(opus, [{ account: "a", usage: claude }])).toEqual({ pool: "plan:7d:opus" });
        const stamped = { ...opus, pool: "plan:7d:opus" };
        expect(serviceState({ account: "a", usage: claude }, [stamped], { id: "claude-haiku-5" }, filed)).toEqual({
            kind: "ready",
            room: 40,
            renewsAt: weekly,
        });
        expect(serviceState({ account: "a", usage: claude }, [stamped], { id: "claude-opus-5-5" }, filed)).toEqual({
            kind: "spent",
            reopensAt: weekly + 120,
            pool: "Opus",
        });
    });

    test("is left unresolved where the reading beside it cannot say, and judged as it stands then", () => {
        const accounts = filing(instant + 60);
        // A refusal naming no instant takes its pool's reset instead; one no reading measures, and a person's mark, nothing.
        const noInstant = refusal({ kind: "limit", account: "a", model: "gpt-6.1-sol", at: filed });
        expect(refusedPoolOf(noInstant, accounts)).toEqual({});
        expect(stampedRefusal(noInstant, accounts)).toEqual({ ...noInstant, poolResetsAt: Math.floor(filed / 1000) - 60 + 3_600 });
        expect(refusedPoolOf({ ...sol, unmetered: true }, accounts)).toEqual({});
        expect(refusedPoolOf({ ...sol, byHand: true }, accounts)).toEqual({});
        expect(refusedPoolOf({ ...sol, kind: "entitlement" }, accounts)).toEqual({});
        // Naming no account: resolved where the provider has only the one, never across several whose pools may differ.
        const nameless = refusal({ kind: "limit", model: "gpt-6.1-sol", resetsAt: instant, at: filed });
        expect(refusedPoolOf(nameless, accounts)).toEqual({ pool: "plan:7d" });
        expect(refusedPoolOf(nameless, [...accounts, { account: "b", usage: codex(filed - 60_000, instant + 60) }])).toEqual({});
        // An account with no reading, or another account's.
        expect(refusedPoolOf(sol, [{ account: "a" }])).toEqual({});
        expect(refusedPoolOf({ ...sol, account: "gone" }, accounts)).toEqual({});
        // A pool the model spends that publishes no reset, or no length, or whose window closed before the refusal came:
        // the instant may be that pool's, so no pool of its own is concluded. One resetting at the instant still is it.
        const idle = at(filed - 60_000, meter({ periodSeconds: 5 * HOUR, utilization: 0 }), meter({ periodSeconds: WEEK, utilization: 30, resetsAt: instant - 2 * DAY }));
        expect(refusedPoolOf(sol, [{ account: "a", usage: idle }])).toEqual({});
        const unnamedLength = at(filed - 60_000, meter({ id: "plan:tangelo", utilization: 30, resetsAt: instant - 2 * DAY }));
        expect(refusedPoolOf(sol, [{ account: "a", usage: unnamedLength }])).toEqual({});
        const idleAtInstant = at(filed - 60_000, meter({ periodSeconds: 5 * HOUR, utilization: 0 }), meter({ periodSeconds: WEEK, utilization: 30, resetsAt: instant }));
        expect(refusedPoolOf(sol, [{ account: "a", usage: idleAtInstant }])).toEqual({ pool: "plan:7d" });
        const closed = at(
            filed - 6 * 3_600_000,
            meter({ periodSeconds: 5 * HOUR, utilization: 90, resetsAt: Math.floor(filed / 1000) - 600 }),
            meter({ periodSeconds: WEEK, utilization: 30, resetsAt: instant - 2 * DAY }),
        );
        expect(refusedPoolOf(sol, [{ account: "a", usage: closed }])).toEqual({});
    });
});

// 2026-10-09/10-20: a routed model's bench (model-cooldowns.json) and the provider's last refusal were two copies of one
// refusal, and the picker greyed by one while the rail judged by the other. One ledger: every refusal standing over an
// account is laid on its reading, so two models refused on two pools both read spent.
test("every refusal standing over an account is laid on it, not only the provider's last", () => {
    const reading = at(
        500,
        meter({ periodSeconds: 5 * HOUR, utilization: 10, resetsAt: 7_000 }),
        meter({ periodSeconds: WEEK, label: "Opus", utilization: 40, resetsAt: 8_000, gates: { models: ["opus"] } }),
    );
    const opus = refusal({ kind: "limit", account: "a", model: "claude-opus-5-5", at: 1_000 });
    const sonnet = refusal({ kind: "limit", account: "a", model: "claude-sonnet-5", at: 2_000, resetsAt: 7_000 });
    const states = (model: string) => serviceStates([{ account: "a", usage: reading }], [opus, sonnet], { id: model }, 5_000).get("a");
    expect(states("claude-opus-5-5")).toEqual({ kind: "spent", reopensAt: 8_000, pool: "Opus" });
    expect(states("claude-sonnet-5")).toEqual({ kind: "spent", reopensAt: 7_000 });
    // A spent allowance refused after a refused sign-in says the sign-in worked: the newest word on the account decides.
    const revoked = refusal({ kind: "auth", account: "a", at: 1_500 });
    expect(serviceStates([{ account: "a", usage: reading }], [revoked, sonnet], { id: "claude-sonnet-5" }, 5_000).get("a")).toEqual({
        kind: "spent",
        reopensAt: 7_000,
    });
});

// 2026-10-17: a Kimi credential benched for thirty minutes, its five-hour window two hours from reopening, was re-run at
// thirty minutes and refused again. A bench is a floor under the account's reopening, never the reopening itself.
test("a translator bench lifts only once the pools it holds have reopened too", () => {
    const full = at(500, meter({ periodSeconds: 5 * HOUR, utilization: 100, resetsAt: 9_000 }));
    expect(serviceState({ account: "a", usage: full, cooling: { until: 2_000, reason: "429" } }, [], undefined, 1_000_000)).toEqual({
        kind: "blocked",
        fix: "wait",
        reason: "429",
        until: 9_000,
    });
});

// The answer every gate, listing and picker reads (2026-10-13: Sol subagents spawned onto a Codex whose every account
// was refused, while the picker greyed the row; 2026-10-19: Auto read the readings alone).
test("a provider's capacity for a model is spent only when no account can serve it, and says when one is back", () => {
    const room = at(5_000, meter({ periodSeconds: 5 * HOUR, utilization: 30, resetsAt: 9_000 }));
    const accounts = [
        { account: "a", usage: room },
        { account: "b", usage: room },
    ];
    const a = refusal({ kind: "limit", account: "a", model: "sol", resetsAt: 8_000, at: 6_000 });
    const b = refusal({ kind: "limit", account: "b", model: "sol", resetsAt: 7_000, at: 6_000 });
    expect(fleetCapacity(accounts, [a, b], { id: "sol" }, 6_000_000)).toEqual({ kind: "spent", accounts: 2, reopensAt: 7_000, pool: undefined });
    expect(fleetCapacity(accounts, [a], { id: "sol" }, 6_000_000)).toEqual({ kind: "serving", serving: 1, accounts: 2, roomMeasuredAt: 5_000 });
    // An account nothing has measured may still answer: it keeps the model servable.
    expect(fleetCapacity([...accounts, { account: "c" }], [a, b], { id: "sol" }, 6_000_000)).toEqual({
        kind: "serving",
        serving: 1,
        accounts: 3,
        roomMeasuredAt: undefined,
    });
    // No account at all says nothing either way.
    expect(fleetCapacity([], [a], { id: "sol" }, Date.now())).toEqual({ kind: "unknown" });
    // A plan that publishes no reading (Cursor's) is spent for a model every account refused, and only that model.
    const cursor = [{ account: "x" }, { account: "y" }];
    const refused = [refusal({ kind: "limit", account: "x", model: "composer-2.5" }), refusal({ kind: "limit", account: "y", model: "composer-2.5" })];
    expect(fleetCapacity(cursor, refused, { id: "composer-2.5" }, 2_000).kind).toBe("spent");
    expect(fleetCapacity(cursor, refused, { id: "gpt-6" }, 2_000).kind).toBe("serving");
    // An account refused outright is blocked for every model.
    expect(fleetCapacity([{ account: "x" }], [refusal({ kind: "entitlement", account: "x" })], { id: "gpt-6" }, 2_000).kind).toBe("spent");
});

test("an account whose plan does not include a model is outside that model's fleet, and only that model's", () => {
    // 2026-11-19: two ChatGPT Free sign-ins back from their monthly reset, and the Team one, the only one running Sol, spent.
    const free = at(5_000, meter({ periodSeconds: MONTH, utilization: 0, resetsAt: 9_000_000 }));
    const spentTeam = at(5_000, meter({ periodSeconds: 5 * HOUR, utilization: 100, resetsAt: 9_000 }));
    const freeModels = ["gpt-6-luna", "gpt-6.1-terra"];
    const accounts: ServiceFacts[] = [
        { account: "free-a", usage: free, models: freeModels },
        { account: "free-b", usage: free, models: freeModels },
        { account: "team", usage: spentTeam, models: ["gpt-6.2-sol", ...freeModels] },
    ];
    const sol = serviceStates(accounts, [], { id: "gpt-6.2-sol", label: "GPT-6.2-Sol" }, 6_000_000);
    expect(sol.get("free-a")).toEqual({ kind: "blocked", fix: "plan", reason: "GPT-6.2-Sol is not on this account's plan" });
    expect(sol.get("team")?.kind).toBe("spent");
    // Sol is back when the Team account is, and the Free ones are not counted toward it.
    expect(fleetCapacity(accounts, [], { id: "gpt-6.2-sol" }, 6_000_000)).toEqual({ kind: "spent", accounts: 1, reopensAt: 9_000, pool: undefined });
    // Every account runs Luna: the Free ones' room serves it.
    expect(fleetCapacity(accounts, [], { id: "gpt-6-luna" }, 6_000_000)).toEqual({ kind: "serving", serving: 2, accounts: 3, roomMeasuredAt: 5_000 });
    // With no model asked about, nothing is off any plan.
    expect(serviceStates(accounts, [], undefined, 6_000_000).get("free-a")?.kind).toBe("ready");
    // A model no account lists under this id (an alias, a suffix) judges nobody off plan, and neither does a missing list.
    expect(serviceStates(accounts, [], { id: "gpt-6.2-sol-high" }, 6_000_000).get("free-a")?.kind).toBe("ready");
    const unlisted = [{ account: "fresh", usage: free }, ...accounts];
    expect(serviceStates(unlisted, [], { id: "gpt-6.2-sol" }, 6_000_000).get("fresh")?.kind).toBe("ready");
    expect(fleetCapacity(unlisted, [], { id: "gpt-6.2-sol" }, 6_000_000)).toMatchObject({ kind: "serving", serving: 1, accounts: 2 });
});

// 2026-12-23: the provider's own word on one account's plan, which no listing overrules and which says nothing of the rest.
test("an account refused a model as off its plan is outside that model's fleet, whatever any listing says, and only that model's", () => {
    const roomy = at(5_000, meter({ periodSeconds: MONTH, utilization: 0, resetsAt: 9_000_000 }));
    const accounts: ServiceFacts[] = [
        // Its listing carries the model, and its own refusal says otherwise.
        { account: "small", usage: roomy, models: ["opus-5-5"], refusedModels: ["opus-5-5"] },
        { account: "full", usage: roomy, models: ["opus-5-5"] },
    ];
    const opus = serviceStates(accounts, [], { id: "opus-5-5", label: "Opus 5.5" }, 6_000_000);
    expect(opus.get("small")).toEqual({ kind: "blocked", fix: "plan", reason: "Opus 5.5 is not on this account's plan" });
    expect(opus.get("full")?.kind).toBe("ready");
    expect(fleetCapacity(accounts, [], { id: "opus-5-5" }, 6_000_000)).toMatchObject({ kind: "serving", serving: 1, accounts: 1 });
    expect(serviceStates(accounts, [], { id: "haiku-4-5" }, 6_000_000).get("small")?.kind).toBe("ready");
    expect(serviceStates(accounts, [], undefined, 6_000_000).get("small")?.kind).toBe("ready");
    // Where no source lists any model, as Cursor's and Claude's do not, the refusal alone says it.
    const unlisted = accounts.map(({ models: _listed, ...facts }) => facts);
    expect(serviceStates(unlisted, [], { id: "opus-5-5" }, 6_000_000).get("small")?.kind).toBe("blocked");
    expect(serviceStates(unlisted, [], { id: "opus-5-5" }, 6_000_000).get("full")?.kind).toBe("ready");
});

test("an answer on one model covers another only where every pool the other spends gates it too", () => {
    const codex = usage(meter({ periodSeconds: 5 * HOUR, utilization: 0 }), meter({ periodSeconds: WEEK, utilization: 0 }));
    expect(answerCovers(codex, { id: "gpt-6-luna" }, { id: "gpt-6.1-sol" })).toBe(true);
    // A plan with no entitlement to a model meters it by a pool of its own.
    const free = usage(
        meter({ periodSeconds: MONTH, utilization: 0 }),
        meter({ group: { id: "entitlement:gpt-6.1-sol", gates: { models: ["gpt-6.1-sol"] } }, id: "entitlement:gpt-6.1-sol", utilization: 100 }),
    );
    expect(answerCovers(free, { id: "gpt-6-luna" }, { id: "gpt-6.1-sol" })).toBe(false);
    // Haiku's answer says nothing of Opus's own slice, and Opus's says everything of Haiku's pools.
    expect(answerCovers(CLAUDE, { id: "claude-haiku-4-5" }, { id: "claude-opus-4-6" })).toBe(false);
    expect(answerCovers(CLAUDE, { id: "claude-opus-4-6" }, { id: "claude-haiku-4-5" })).toBe(true);
    // Nothing read proves nothing.
    expect(answerCovers(undefined, { id: "gpt-6-luna" }, { id: "gpt-6.1-sol" })).toBe(false);
});

// The daemon's pick and every window that draws where a turn runs read this one rule over the switch-offs the refusals
// feed carries; the window that lacked them ticked a flapping account the daemon placed nothing on (2026-11-15).
test("an account switched off twice within the week flaps; once, or twice a week apart, it does not, and a switch-off ages out on the clock", () => {
    const now = 1_800_000_000_000;
    const day = 86_400_000;
    const offs = { twice: [now - 3 * day, now - day], once: [now - day], apart: [now - FLAPPING_WINDOW_MS - day, now - day] };
    expect([...flappingAccounts(offs, now)]).toEqual(["twice"]);
    expect([...flappingAccounts(offs, now + FLAPPING_WINDOW_MS)]).toEqual([]);
    expect([...flappingAccounts(undefined, now)]).toEqual([]);
});

// 2026-11-19: the daemon lapsed a window past its reset as it read its store, the rule did not, and an editor holding
// the facts it had been sent judged the same account spent, "back at 12:00", five minutes after 12:00, while the daemon
// judged it ready. The rule now takes every reading as it stands at the instant it judges, so both sides agree.
test("a reading judged after its window resets reads the same whether or not anyone lapsed it first", () => {
    const reset = Date.parse("2026-11-19T12:00:00Z") / 1000;
    const read = (reset - 30 * 60) * 1000;
    const held = at(
        read,
        meter({ periodSeconds: 5 * HOUR, label: "5-hour", utilization: 100, resetsAt: reset }),
        meter({ periodSeconds: WEEK, label: "Weekly", utilization: 40, resetsAt: reset + 4 * DAY }),
    );
    const refused = refusal({ kind: "limit", account: "a", model: "gpt-x", at: read + 60_000, resetsAt: reset });
    const after = (reset + 5 * 60) * 1000;
    const asSent = serviceStates([{ account: "a", usage: held }], [refused], { id: "gpt-x" }, after).get("a");
    const asStored = serviceStates([{ account: "a", usage: usageAt(held, after) }], [refused], { id: "gpt-x" }, after).get("a");
    expect(asSent).toEqual({ kind: "ready", room: 60, renewsAt: reset + 4 * DAY });
    expect(asStored).toEqual(asSent);
    expect(fleetCapacity([{ account: "a", usage: held }], [refused], { id: "gpt-x" }, after)).toEqual({
        kind: "serving",
        serving: 1,
        accounts: 1,
        roomMeasuredAt: read,
    });
    // A second before the reset the same facts read spent until it.
    expect(serviceStates([{ account: "a", usage: held }], [refused], { id: "gpt-x" }, reset * 1000 - 1000).get("a")).toEqual({
        kind: "spent",
        reopensAt: reset,
    });
    // A reading whose every window has closed says nothing about now: the account reads as unmeasured.
    expect(serviceState({ account: "a", usage: at(read, meter({ periodSeconds: 5 * HOUR, utilization: 100, resetsAt: reset })) }, [], undefined, after)).toEqual({
        kind: "unknown",
    });
});

test("a provider's picture is valid until the soonest instant the clock alone changes any of it", () => {
    const now = Date.parse("2026-11-19T12:00:00Z");
    const s = Math.floor(now / 1000);
    const reading = at(
        now - 60_000,
        meter({ periodSeconds: 5 * HOUR, utilization: 30, resetsAt: s + 7_200 }),
        meter({ periodSeconds: WEEK, utilization: 20, resetsAt: s + DAY }),
    );
    const facts: ServiceFacts[] = [{ account: "a", usage: reading }];
    const states = serviceStates(facts, [], undefined, now);
    // The five-hour pool resetting is the first change.
    expect(capacityValidUntil(facts, states, [], undefined, now)).toBe((s + 7_200) * 1000);
    // A refusal's own instant, a bench's end and a switch-off ageing out each come sooner when they do.
    const refused = refusal({ kind: "limit", account: "a", at: now - 1_000, resetsAt: s + 600 });
    expect(capacityValidUntil(facts, serviceStates(facts, [refused], undefined, now), [refused], undefined, now)).toBe((s + 600) * 1000);
    const benched: ServiceFacts[] = [{ account: "a", usage: reading, cooling: { until: s + 300 } }];
    expect(capacityValidUntil(benched, serviceStates(benched, [], undefined, now), [], undefined, now)).toBe((s + 300) * 1000);
    const switchedOff = now - FLAPPING_WINDOW_MS + 120_000;
    expect(capacityValidUntil(facts, states, [], { a: [switchedOff] }, now)).toBe(switchedOff + FLAPPING_WINDOW_MS);
    // Instants already past are judged; nothing ahead is nothing to wait for.
    expect(capacityValidUntil([{ account: "a" }], new Map(), [refusal({ kind: "limit", resetsAt: s - 1 })], undefined, now)).toBeUndefined();
});

// 2026-12-17: Google stopped returning `google:gemini-weekly` from its summary endpoint while `fetchAvailableModels`
// reported the exact same weekly Gemini allowance as `google:models:gemini` at 0% used. The stale carried-forward
// `google:gemini-weekly` (100%, `missingSince`) sat beside the fresh `google:models:gemini` (0%) and kept every
// Gemini 4 Neon model spent for days after the user hit the 5-hour third-party limit on Opus 5.5.
test("every endpoint gives one allowance the same id, so a carried-forward copy cannot sit beside a fresh reading", () => {
    const now = Date.parse("2026-12-17T13:44:00Z");
    const staleReset = Date.parse("2026-12-21T00:16:50Z") / 1000;
    const freshReset = Date.parse("2026-12-24T13:43:49Z") / 1000;

    // Both endpoints name the weekly Gemini allowance `gemini:7d`, while one whose length is unknown stays `gemini`.
    expect(windowId(GOOGLE_GEMINI_GROUP, WEEK, GEMINI.gates, GEMINI.gates)).toBe("gemini:7d");
    expect(windowId(GOOGLE_GEMINI_GROUP, undefined, GEMINI.gates, GEMINI.gates)).toBe("gemini");
    // Reordered or differently cased model lists name the same scope and still yield the group's own id.
    expect(sameGates({ models: ["claude", "gpt"] }, { models: ["GPT", "Claude"] })).toBe(true);
    expect(windowId(GOOGLE_THIRD_PARTY_GROUP, WEEK, { models: ["GPT", "Claude"] }, THIRD_PARTY.gates)).toBe("3p:7d");
    expect(windowId(GOOGLE_THIRD_PARTY_GROUP, 5 * HOUR, THIRD_PARTY.gates, THIRD_PARTY.gates)).toBe("3p:5h");

    // First-wins deduplication by id keeps only the fresh reading (`0%`), never a carried-forward `missingSince` copy.
    const freshPerModel = meter({ group: GEMINI, label: "Gemini models", periodSeconds: WEEK, utilization: 0, resetsAt: freshReset });
    const staleCarried = meter({
        group: GEMINI,
        label: "Gemini Models · Weekly Limit Remaining",
        periodSeconds: WEEK,
        utilization: 100,
        resetsAt: staleReset,
        missingSince: Math.floor(now / 1000) - 600,
    });
    const fiveHour3p = meter({ group: THIRD_PARTY, label: "Claude and GPT models", periodSeconds: 5 * HOUR, utilization: 100, resetsAt: Date.parse("2026-12-17T18:38:58Z") / 1000 });
    const reading = at(now - 5_000, freshPerModel, staleCarried, fiveHour3p);
    expect(windowsOf(reading).map((entry) => [entry.id, entry.utilization])).toEqual([
        ["gemini:7d", 0],
        ["3p:5h", 100],
    ]);
    expect(serviceStates([{ account: "a", usage: reading }], [], { id: "gemini-4-neon" }, now).get("a")).toEqual({
        kind: "ready",
        room: 100,
        renewsAt: freshReset,
    });

    // A persisted pre-group reading holding both old keys collapses onto `gemini:7d` when converted as well.
    const legacyBoth = legacyUsage({
        measuredAt: now - 5_000,
        windows: [
            { kind: "google:models:gemini", label: "Gemini models", utilization: 0, resetsAt: freshReset, periodSeconds: WEEK, gates: { models: ["gemini"] } },
            { kind: "google:gemini-weekly", label: "Gemini Models · Weekly Limit Remaining", utilization: 100, resetsAt: staleReset, periodSeconds: WEEK, gates: { models: ["gemini"] }, missingSince: Math.floor(now / 1000) - 600 },
            { kind: "google:3p-5h", label: "Claude and GPT models", utilization: 100, resetsAt: Date.parse("2026-12-17T18:38:58Z") / 1000, gates: { models: ["claude", "gpt"] } },
        ],
    });
    expect(windowsOf(legacyBoth).map((entry) => [entry.id, entry.utilization])).toEqual([
        ["gemini:7d", 0],
        ["3p:5h", 100],
    ]);

    // Without a fresh replacement, the carried `missingSince` copy still stands under usageAt until its reset.
    const weekly3p = meter({ group: THIRD_PARTY, label: "Claude and GPT models", periodSeconds: WEEK, utilization: 10, resetsAt: freshReset });
    const unreplaced = at(now - 5_000, staleCarried, fiveHour3p, weekly3p);
    expect(windowsOf(usageAt(unreplaced, now)).map((entry) => entry.id)).toEqual(["gemini:7d", "3p:7d", "3p:5h"]);
    expect(windowsOf(usageAt(unreplaced, (staleReset + 60) * 1000)).map((entry) => entry.id)).toEqual(["3p:7d", "3p:5h"]);
});

test("windowFor resolves both current window ids and pre-group refusal pool keys", () => {
    expect(windowFor(CLAUDE, "plan:5h")?.id).toBe("plan:5h");
    expect(windowFor(CLAUDE, "five_hour")?.id).toBe("plan:5h");
    expect(windowFor(CLAUDE, "seven_day")?.id).toBe("plan:7d");
    expect(windowFor(CLAUDE, "seven_day_opus")?.id).toBe("plan:7d:opus");
    expect(windowFor(CLAUDE, "model:Opus")?.id).toBe("plan:7d:opus");
    expect(windowFor(GOOGLE, "google:3p-weekly")?.id).toBe("3p:7d");
    expect(windowFor(GOOGLE, "google:gemini-weekly")?.id).toBe("gemini:7d");

    // An old refusal stored under a legacy `pool` key still pins its matching window on a group-shaped reading.
    const filed = Date.parse("2026-12-14T12:00:00Z");
    const instant = Date.parse("2026-12-21T00:16:50Z") / 1000;
    const now = Date.parse("2026-12-17T13:44:00Z");
    const reading = at(now - 5_000, meter({ group: GEMINI, label: "Gemini models", periodSeconds: WEEK, utilization: 10, resetsAt: instant + 40 * 60 }));
    const oldPoolRefusal = refusal({
        kind: "limit",
        account: "a",
        model: "gemini-4-hydrogen-high",
        at: filed,
        resetsAt: instant,
        pool: "google:gemini-weekly",
    });
    expect(serviceStates([{ account: "a", usage: reading }], [oldPoolRefusal], { id: "gemini-4-neon" }, now).get("a")).toEqual({
        kind: "spent",
        reopensAt: instant,
        pool: "Gemini models",
    });
    // Without the resolved `pool`, the 40-minute reset shift leaves other models in the family ready.
    expect(serviceStates([{ account: "a", usage: reading }], [{ ...oldPoolRefusal, pool: undefined }], { id: "gemini-4-neon" }, now).get("a")).toEqual({
        kind: "ready",
        room: 90,
        renewsAt: instant + 40 * 60,
    });
    expect(legacyWindowId("google:3p-5h")).toBe("3p:5h");
});

test("a refusal stamped on a retired pool never hijacks a renewed replacement pool for other models in the family", () => {
    const filed = Date.parse("2026-12-14T00:23:32Z");
    const oldReset = Date.parse("2026-12-21T00:16:50Z") / 1000;
    const now = Date.parse("2026-12-17T13:44:00Z");
    const freshGemini = meter({
        group: GEMINI,
        label: "Gemini models",
        utilization: 0,
        resetsAt: Date.parse("2026-12-24T13:43:49Z") / 1000,
        periodSeconds: WEEK,
    });
    const oldRefusal = refusal({
        kind: "limit",
        account: "a",
        model: "gemini-4-hydrogen-high",
        at: filed,
        resetsAt: oldReset,
        pool: "gemini:retired",
    });
    const accounts: ServiceFacts[] = [{ account: "a", usage: at(now - 5_000, freshGemini) }];
    // The stamped `gemini:retired` is gone and `gemini:7d` renewed to Dec 24: hold only the refused
    // model itself, never `gemini-4-neon`.
    expect(serviceStates(accounts, [oldRefusal], { id: "gemini-4-neon" }, now).get("a")).toEqual({
        kind: "ready",
        room: 100,
        renewsAt: freshGemini.resetsAt,
    });
    expect(serviceStates(accounts, [oldRefusal], { id: "gemini-4-hydrogen-high" }, now).get("a")).toEqual({
        kind: "spent",
        reopensAt: oldReset,
        pool: "Gemini 4 Hydrogen High",
    });
    // If the replacement pool still resets at the refusal's instant, it IS the renamed pool and still binds the family.
    const sameReset = { ...freshGemini, resetsAt: oldReset + 60 };
    expect(serviceStates([{ account: "a", usage: at(now - 5_000, sameReset) }], [oldRefusal], { id: "gemini-4-neon" }, now).get("a")).toEqual({
        kind: "spent",
        reopensAt: oldReset,
        pool: "Gemini models",
    });
});

test("refusalGatesModel and refusalAppliesToModel scope limit refusals to the models their pool gates", () => {
    const now = Date.parse("2026-12-17T13:44:00Z");
    const opusReset = Date.parse("2026-12-17T18:38:58Z") / 1000;
    const reading = at(
        now - 5_000,
        meter({ group: GEMINI, label: "Gemini models", periodSeconds: WEEK, utilization: 0 }),
        meter({ group: THIRD_PARTY, label: "Claude and GPT models", periodSeconds: WEEK, utilization: 0 }),
    );
    const opusRefusal = refusal({ kind: "limit", account: "a", model: "claude-opus-5-5-high", at: now - 10_000, resetsAt: opusReset });
    const accounts: ServiceFacts[] = [{ account: "a", usage: reading }];
    expect(refusalGatesModel(opusRefusal, reading, { id: "gemini-4-neon" })).toBe(false);
    expect(refusalGatesModel(opusRefusal, reading, { id: "claude-opus-5-5-high" })).toBe(true);
    expect(refusalGatesModel(opusRefusal, reading, { id: "claude-sonnet-5-5-high" })).toBe(true);
    expect(refusalAppliesToModel(opusRefusal, accounts, { id: "gemini-4-neon" }, now)).toBe(false);
    expect(refusalAppliesToModel(opusRefusal, accounts, { id: "claude-opus-5-5-high" }, now)).toBe(true);
    // Auth, entitlement and provider-wide refusals still apply to every model.
    expect(refusalAppliesToModel(refusal({ kind: "auth", account: "a" }), accounts, { id: "gemini-4-neon" }, now)).toBe(true);
    expect(refusalAppliesToModel(refusal({ kind: "entitlement", account: "a" }), accounts, { id: "gemini-4-neon" }, now)).toBe(true);
    expect(refusalAppliesToModel(refusal({ kind: "limit", account: "a" }), accounts, { id: "gemini-4-neon" }, now)).toBe(true);
});
