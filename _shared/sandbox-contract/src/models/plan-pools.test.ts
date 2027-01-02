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
    type MeterSpec,
    namedPeriod,
    NEARLY_OUT_ROOM,
    PLAN_GROUP,
    PLENTY_LEFT,
    preferredAccount,
    readingHeadroom,
    refusalAppliesToModel,
    refusalVerdict,
    refusedInstant,
    refusedPoolOf,
    refusedPoolReset,
    renewalOf,
    scopedWindow,
    type ServiceFacts,
    serviceState,
    serviceStates,
    type Spend,
    stampedRefusal,
    uncoveredModels,
    usageAt,
    windowById,
    windowLive,
    windowPeriod,
    windowsOf,
} from "./plan-pools.js";
import type { AccountState, AccountUsage, ProviderRefusal, UsageWindow } from "../schemas/providers/plan-limits.js";

// Whether an account can serve a turn, judged by one rule in the daemon and the browser alike. Most cases here are an
// incident: accounts read spent for days while they served, or ready while every turn on them was refused.

const HOUR = 3_600;
const DAY = 86_400;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;
// An instant inside every window the fixtures read in the first seconds of the epoch, since the rule takes each reading as
// it stands at the instant it judges.
const SOON = 10_000;
const seconds = (iso: string): number => Date.parse(iso) / 1000;

const PLAN: GroupSpec = { id: PLAN_GROUP, gates: "all" };
const THIRD_PARTY: GroupSpec = { id: GOOGLE_THIRD_PARTY_GROUP, label: "Claude and GPT models", gates: { models: ["claude", "gpt"] } };
const GEMINI: GroupSpec = { id: GOOGLE_GEMINI_GROUP, label: "Gemini models", gates: { models: ["gemini"] } };
const WEB: GroupSpec = { id: "surface:web", label: "Web", gates: "none" };

type Over = Partial<MeterSpec>;
const pool = (group: GroupSpec, periodSeconds: number) => (utilization: number, resetsAt?: number, over: Over = {}): MeterSpec => ({ group, periodSeconds, utilization, resetsAt, ...over });
const fiveHours = pool(PLAN, 5 * HOUR);
const week = pool(PLAN, WEEK);
const month = pool(PLAN, MONTH);
const thirdParty = pool(THIRD_PARTY, WEEK);
const gemini = pool(GEMINI, WEEK);
const OPUS_SLICE: Over = { label: "Opus", gates: { models: ["Opus"] } };
const ROUNDED: Over = { rounded: true };

const at = (measuredAt: number, ...meters: MeterSpec[]): AccountUsage => ({ groups: allowanceGroups(meters), measuredAt });
const usage = (...meters: MeterSpec[]): AccountUsage => at(0, ...meters);
const refusal = (over: Partial<ProviderRefusal> = {}): ProviderRefusal => ({ kind: "limit", at: 1_000, message: "no.", ...over });

const ready = (room: number, renewsAt?: number, spend?: Spend): AccountState => ({ kind: "ready", room, ...(renewsAt === undefined ? {} : { renewsAt }), ...(spend === undefined ? {} : { spend }) });
const spent = (reopensAt?: number, named?: string): AccountState => ({ kind: "spent", ...(reopensAt === undefined ? {} : { reopensAt }), ...(named === undefined ? {} : { pool: named }) });
const RECONNECT: AccountState = { kind: "blocked", fix: "reconnect", reason: "no." };
// The verdict on one account `a`, and what a refusal is judged to be over it.
const stateOf = (reading: AccountUsage | undefined, refusals: readonly ProviderRefusal[], model: string | undefined, now = SOON): AccountState | undefined =>
    serviceStates([{ account: "a", usage: reading }], refusals, model === undefined ? undefined : { id: model }, now).get("a");
const verdict = (refused: ProviderRefusal, reading: AccountUsage | undefined, now = SOON) => refusalVerdict(refused, [{ account: "a", usage: reading }], now);

const GOOGLE = usage(gemini(100), thirdParty(27));
const CLAUDE = usage(fiveHours(12), week(30), week(100, undefined, OPUS_SLICE), pool(WEB, WEEK)(99));

describe("which pool gates a model", () => {
    test("one naming it by a run of whole words in its id or label", () => {
        const gated = (models: string[], id: string, label?: string) => gatesModel({ models }, label === undefined ? { id } : { id, label });
        expect(gated(["Opus"], "some-id", "Claude Opus 4.6")).toBe(true);
        expect(gated(["claude opus"], "claude-opus-4-6")).toBe(true);
        expect(gated(["opus claude"], "claude-opus-4-6")).toBe(false);
        expect(gated(["son"], "claude-sonnet-4-6")).toBe(false);
        expect([gatesModel("all", { id: "x" }), gatesModel("none", { id: "x" })]).toEqual([true, false]);
    });

    test("a current GPT 6 Astra restriction covers its minor releases until reset", () => {
        const name = "gpt-6-astra";
        const group = { id: `entitlement:${name}`, label: name, gates: { models: [name] } };
        const restriction = { group, utilization: 100, resetsAt: 1_000 };
        const reading = usage(week(24, 9_000), restriction);
        const astra = { id: "gpt-6.3-astra", label: "GPT-6.3-Astra" };
        expect(scopedWindow(reading, astra)?.id).toBe(group.id);
        expect(stateOf(reading, [], astra.id)).toEqual(spent(1_000, name));
        for (const id of ["gpt-6.2-sol", "gpt-6-luna", "gpt-7.1-astra", "gpt-6.3-astral"]) {
            expect(stateOf(reading, [], id)).toEqual(ready(76, 9_000, "closing"));
        }
        expect(gatesModel({ models: ["gpt-6.2-astra"] }, astra)).toBe(false);
        expect(stateOf(reading, [], astra.id, 1_000_000)).toEqual(ready(76, 9_000, "closing"));
        // Older snapshots carried the restriction even after the plan reopened early.
        const carried = usage(week(24, 9_000), { ...restriction, missingSince: 5 });
        expect(windowsOf(usageAt(carried, SOON)).map((window) => window.id)).toEqual(["plan:7d"]);
        expect(stateOf(carried, [], astra.id)).toEqual(ready(76, 9_000, "closing"));
    });

    test.each([
        ["Claude on Google", GOOGLE, "claude-opus-4-6-thinking", "3p:7d"],
        ["Gemini on Google", GOOGLE, "gemini-3-pro", "gemini:7d"],
        // A model family with no published pool is unmeasured, not blocked.
        ["a family no pool names", GOOGLE, "kimi-k2", undefined],
        ["Haiku past a spent Opus slice", CLAUDE, "claude-haiku-4-5", "plan:7d"],
        ["Opus by its own slice", CLAUDE, "claude-opus-4-6", "plan:7d:opus"],
        ["no model, the tightest that gates any", CLAUDE, undefined, "plan:7d:opus"],
        // Tied, the sooner to reset binds, so an idle reading does not pin the week; but a full five hours reopening does
        // not free an account whose week is full too.
        ["a tie below full, the sooner reset", usage(week(0, 600_000), fiveHours(0, 20_000)), undefined, "plan:5h"],
        ["a tie at full, the longer", usage(week(100, 600_000), fiveHours(100, 20_000)), undefined, "plan:7d"],
    ])("binding: %s", (_name, reading, model, id) => {
        expect(bindingWindow(reading, model === undefined ? undefined : { id: model })?.id).toBe(id);
    });

    test("a model's own pool is the more specific one, and none where two tie", () => {
        const slices = (...names: string[]) => usage(...names.map((name) => week(10, undefined, { gates: { models: [name] } })));
        expect(scopedWindow(CLAUDE, { id: "claude-haiku-4-5" })).toBeUndefined();
        expect(scopedWindow(slices("Opus", "Claude Opus"), { id: "claude-opus-4-6" })?.id).toBe("plan:7d:claude-opus");
        expect(scopedWindow(slices("Opus", "Claude"), { id: "claude-opus-4-6" })).toBeUndefined();
    });

    test("the served models no pool covers are named", () => {
        const models = [{ id: "claude-opus-4-6-thinking" }, { id: "gemini-3.8-flash-high" }];
        expect(uncoveredModels(windowsOf(usage(thirdParty(100))), models)).toEqual(["gemini-3.8-flash-high"]);
        expect(uncoveredModels(windowsOf(usage(fiveHours(10))), models)).toEqual([]);
        expect(uncoveredModels(windowsOf(usage(pool(WEB, WEEK)(10))), [{ id: "opus" }])).toEqual(["opus"]);
    });

    test("an answer on one model covers another only where every pool the other spends gates it too", () => {
        const covers = (reading: AccountUsage | undefined, answered: string, other: string) => answerCovers(reading, { id: answered }, { id: other });
        const free = usage(month(0), { group: { id: "entitlement", gates: { models: ["gpt-6.1-sol"] } }, utilization: 100 });
        expect(covers(usage(fiveHours(0), week(0)), "gpt-6-luna", "gpt-6.1-sol")).toBe(true);
        expect(covers(free, "gpt-6-luna", "gpt-6.1-sol")).toBe(false);
        expect(covers(CLAUDE, "claude-haiku-4-5", "claude-opus-4-6")).toBe(false);
        expect(covers(CLAUDE, "claude-opus-4-6", "claude-haiku-4-5")).toBe(true);
        expect(covers(undefined, "gpt-6-luna", "gpt-6.1-sol")).toBe(false);
    });
});

describe("how long a window runs, and when it is over", () => {
    test.each<[string, string | undefined, ReturnType<typeof namedPeriod>]>([
        ["five_hour", undefined, { seconds: 5 * HOUR, short: "5h" }],
        ["seven_day_opus", undefined, { seconds: WEEK, short: "wk" }],
        ["google:gemini-weekly", "Gemini Models · Weekly Limit Remaining", { seconds: WEEK, short: "wk" }],
        ["model:Fable", "Weekly · Fable", { seconds: WEEK, short: "wk" }],
        ["monthly", undefined, { seconds: MONTH, short: "mo" }],
        ["claude:12_hour", undefined, { seconds: 12 * HOUR, short: "12h" }],
        ["daily", undefined, { seconds: DAY, short: "24h" }],
        ["30_minutes", undefined, { seconds: 1_800, short: "30m" }],
        // Words naming no length answer nothing, rather than guessing one.
        ["claude:tangelo", "Fable", undefined],
    ])("the words %s (%s) are read as a length", (kind, label, period) => {
        expect(namedPeriod(label === undefined ? { kind } : { kind, label })).toEqual(period);
    });

    test("a window's length is the one its reader stated, never guessed from its id or label", () => {
        const stated = [90, 1_800, 5 * HOUR, DAY, 3 * DAY, WEEK, 28 * DAY, 31 * DAY, 32 * DAY].map((periodSeconds) => windowPeriod({ periodSeconds })?.short);
        expect(stated).toEqual(["90s", "30m", "5h", "24h", "3d", "wk", "mo", "mo", "32d"]);
        const unstated: UsageWindow = { id: "gemini:7d", label: "Weekly", utilization: 1, gates: "all" };
        expect(windowPeriod(unstated)).toBeUndefined();
    });

    const NOW = 1_700_000_000_000;
    const hoursAgo = (hours: number) => NOW - hours * HOUR * 1000;
    test.each<[string, Pick<UsageWindow, "periodSeconds" | "resetsAt">, number, boolean]>([
        ["until its published reset, whatever its length", { periodSeconds: 5 * HOUR, resetsAt: NOW / 1000 + 60 }, 50, true],
        ["not past it", { periodSeconds: WEEK, resetsAt: NOW / 1000 - 1 }, 0, false],
        // What an idle five-hour pool is published with.
        ["with no reset, for its length", { periodSeconds: 5 * HOUR }, 4, true],
        ["and no longer", { periodSeconds: 5 * HOUR }, 6, false],
        ["for good, where nothing states either", {}, 400, true],
    ])("a reading is live %s", (_name, window, age, live) => {
        expect(windowLive({ id: "x", utilization: 1, gates: "all", ...window }, hoursAgo(age), NOW)).toBe(live);
    });

    test("a pool whose window closed since its reading stays on the account, at the floor and marked lapsed", () => {
        const reset = hoursAgo(5) / 1000;
        const later = NOW / 1000 + 100 * HOUR;
        const stale = at(hoursAgo(8), fiveHours(63, reset, { rounded: true, runsOutAt: reset - HOUR }), week(42, later));
        const current = usageAt(stale, NOW);
        expect(windowById(current, "plan:5h")).toEqual({ id: "plan:5h", periodSeconds: 5 * HOUR, utilization: 0, gates: "all", within: "plan:7d", lapsedAt: reset });
        expect(windowById(current, "plan:7d")).toBe(windowById(stale, "plan:7d"));
        expect(bindingWindow(current)?.id).toBe("plan:7d");
        // A surface may run it over rows the daemon already ran it over.
        expect(usageAt(current, NOW)).toBe(current);
        expect(windowById(usageAt(at(hoursAgo(6), fiveHours(0), week(5, later)), NOW), "plan:5h")?.lapsedAt).toBe(hoursAgo(1) / 1000);
        // A reading with nothing current left says nothing about now, but what it says of the account's models stands.
        const closed = at(hoursAgo(8), fiveHours(63, reset));
        expect(usageAt(closed, NOW)).toBeUndefined();
        expect(usageAt({ ...closed, unavailableModels: { models: ["opus"] } }, NOW)).toEqual({ ...closed, unavailableModels: { models: ["opus"] }, groups: [] });
    });

    test("a pool the provider stopped reporting is dropped once its window closes", () => {
        const reading = usage(gemini(60, 1_000, { missingSince: 500 }), thirdParty(20, 9_000));
        expect(windowsOf(usageAt(reading, 2_000_000)).map((entry) => entry.id)).toEqual(["3p:7d"]);
        expect(usageAt(reading, 900_000)).toBe(reading);
    });

    // 2026-11-19: the daemon lapsed a window past its reset as it read its store, the rule did not, so the editor called an
    // account spent the daemon judged ready.
    test("a reading judged after its window resets reads the same whether or not anyone lapsed it first", () => {
        const reset = seconds("2026-11-19T12:00:00Z");
        const read = (reset - 30 * 60) * 1000;
        const held = at(read, fiveHours(100, reset), week(40, reset + 4 * DAY));
        const refused = refusal({ at: read + 60_000, resetsAt: reset });
        const after = (reset + 5 * 60) * 1000;
        expect(stateOf(held, [refused], undefined, after)).toEqual(ready(60, reset + 4 * DAY, "paced"));
        expect(stateOf(usageAt(held, after), [refused], undefined, after)).toEqual(ready(60, reset + 4 * DAY, "paced"));
        expect(stateOf(held, [refused], undefined, reset * 1000 - 1000)).toEqual(spent(reset));
        expect(stateOf(at(read, fiveHours(100, reset)), [], undefined, after)).toEqual({ kind: "unknown" });
    });
});

describe("what a reading says by itself", () => {
    const UNCOVERED = { uncovered: ["gemini-3.8-flash-high"] };
    const answered = (reading: AccountUsage, model: string, over: Partial<AccountUsage> = {}): AccountUsage => ({ ...reading, contradicted: { at: 1, model }, ...over });
    test.each<[string, AccountUsage | undefined, string | undefined, AccountState]>([
        ["99.5% still has room", usage(fiveHours(99.5)), undefined, ready(0.5)],
        ["100% is spent until its last full pool reopens", usage(fiveHours(100, 50), week(100, 900)), undefined, spent(900)],
        ["nothing read is unknown", undefined, undefined, { kind: "unknown" }],
        ["a full slice leaves other models their room", CLAUDE, "claude-haiku-4-5", ready(70)],
        ["and the account too, where no model is named", GOOGLE, undefined, ready(73)],
        ["but not its own", CLAUDE, "claude-opus-4-6", spent(undefined, "Opus")],
        ["every slice full reopens with the first", usage(gemini(100, 500), thirdParty(100, 800)), undefined, spent(500, "Gemini models")],
        ["a pool gating every model holds the account", usage(week(100, 900), week(10, undefined, OPUS_SLICE)), undefined, spent(900)],
        // Anthropic reports whole percents: an account read at 100 kept serving for hours, so only a refusal proves it empty.
        ["a rounded 100 is at the line, not spent", usage(fiveHours(75, undefined, ROUNDED), week(100, 900, ROUNDED)), undefined, ready(0, 900)],
        // 2026-10-19: Google's summary stopped naming the Gemini pool, and every account read spent while Gemini served.
        ["full pools beside models none covers are unknown", { ...usage(thirdParty(100, 9_000)), ...UNCOVERED }, undefined, { kind: "unknown" }],
        ["though spent for a model they gate", { ...usage(thirdParty(100, 9_000)), ...UNCOVERED }, "claude-opus-4-6", spent(9_000, "Claude and GPT models")],
        ["and for all where one gates all", { ...usage(week(100, 7_000)), ...UNCOVERED }, undefined, spent(7_000)],
        ["a turn answered on a full pool puts it at the line", answered(usage(gemini(100, 9_000)), "gemini-3-pro"), "gemini-3-pro", ready(0, 9_000)],
        ["never another family's pool", answered(usage(gemini(100, 9_000)), "claude-opus-4-6"), "gemini-3-pro", spent(9_000, "Gemini models")],
        // 2026-12-13: such a turn may have been billed to the credits, which are the owner's to spend.
        ["nor one with paid credits behind it", answered(usage(fiveHours(100, 9_000)), "gpt-5.5", { paidCredits: true }), "gpt-5.5", spent(9_000)],
    ])("%s", (_name, reading, model, state) => {
        expect(readingHeadroom(reading, model === undefined ? undefined : { id: model })).toEqual(state);
    });
});

test("a revoked sign-in outranks a lost seat, which outranks a bench, whatever the meters say", () => {
    const judged = (over: Partial<ServiceFacts>) => serviceState({ account: "a", usage: usage(fiveHours(0)), ...over }, [], undefined, 1_000_000);
    expect(judged({ needsReauth: true, seatRefusal: "no seat" })).toMatchObject({ kind: "blocked", fix: "reconnect" });
    expect(judged({ seatRefusal: "no seat", cooling: { until: 2_000 } })).toEqual({ kind: "blocked", fix: "admin", reason: "no seat" });
    expect(judged({ cooling: { reason: "no project" } })).toEqual({ kind: "blocked", fix: "reconnect", reason: "no project" });
    expect(judged({ cooling: { until: 2_000 } })).toMatchObject({ kind: "blocked", fix: "wait", until: 2_000 });
    // Neither waiting nor reconnecting lifts one its owner must verify, so the row carries the page.
    expect(judged({ cooling: { reason: "Verify.", verify: "https://accounts.google.com/v" } })).toEqual({ kind: "blocked", fix: "verify", reason: "Verify.", url: "https://accounts.google.com/v" });
    expect(judged({ cooling: { until: 999 } })).toEqual(ready(100, undefined, "paced"));
    // 2026-10-17: a credential benched for thirty minutes, its five-hour window two hours from reopening, was re-run at
    // thirty minutes and refused again.
    expect(judged({ usage: at(500, fiveHours(100, 9_000)), cooling: { until: 2_000 } })).toMatchObject({ fix: "wait", until: 9_000 });
});

describe("a refusal on file", () => {
    const own = refusal({ account: "a" });

    test("blocks by its kind, and one of a spent allowance pins only the pool its model spends", () => {
        const on = (over: Partial<ProviderRefusal>, model?: string, reading: AccountUsage | undefined = CLAUDE) =>
            serviceState({ account: "a", usage: reading }, [refusal(over)], model === undefined ? undefined : { id: model }, SOON);
        expect(on({ kind: "auth" })).toEqual(RECONNECT);
        expect(on({ kind: "entitlement" })).toMatchObject({ kind: "blocked", fix: "admin" });
        expect(on({ model: "claude-haiku-4-5" }, "claude-haiku-4-5")).toEqual(spent());
        expect(on({ model: "claude-opus-4-6" }, "claude-haiku-4-5")).toEqual(ready(70, undefined, "paced"));
    });

    test("with no reading at all is a pool of its own, for its own model and no other's", () => {
        const said = refusal({ model: "gpt-6.1-sol", resetsAt: 9_000 });
        expect(stateOf(undefined, [said], undefined)).toEqual(spent(9_000, "GPT 6.1 Sol"));
        expect(stateOf(undefined, [said], "gpt-6-luna")).toEqual({ kind: "unknown" });
        expect(stateOf(undefined, [refusal()], undefined)).toEqual(spent());
    });

    test.each<[string, ProviderRefusal, ServiceFacts[], ReturnType<typeof refusalVerdict>]>([
        ["is answered by room read since", own, [{ account: "a", usage: at(2_000, fiveHours(40)) }], "answered"],
        ["stands over a full pool read since", own, [{ account: "a", usage: at(2_000, fiveHours(100)) }], "standing"],
        ["stands over a rounded 100 read since", own, [{ account: "a", usage: at(2_000, week(100, 900, ROUNDED)) }], "standing"],
        ["stands over room read before it", own, [{ account: "a", usage: at(500, fiveHours(40)) }], "standing"],
        ["is not answered by another account's room", own, [{ account: "a", usage: at(500, fiveHours(40)) }, { account: "b", usage: at(2_000, fiveHours(40)) }], "standing"],
        ["is answered in the pool its model spends", { ...own, model: "gemini-3-pro" }, [{ account: "a", usage: at(2_000, thirdParty(100), gemini(40)) }], "answered"],
        ["and by no other", { ...own, model: "gemini-3-pro" }, [{ account: "a", usage: at(2_000, thirdParty(0), gemini(100)) }], "standing"],
        ["of a sign-in is answered by any reading since", { ...own, kind: "auth" }, [{ account: "a", usage: at(2_000, fiveHours(100)) }], "answered"],
        ["unless the account needs signing in", { ...own, kind: "auth" }, [{ account: "a", usage: at(2_000, fiveHours(100)), needsReauth: true }], "standing"],
        ["of an entitlement is answered by none", { ...own, kind: "entitlement" }, [{ account: "a", usage: at(2_000, fiveHours(40)) }], "standing"],
        ["is gone with its account", { ...own, account: "gone" }, [{ account: "a" }], "gone"],
    ])("%s", (_name, refused, accounts, answer) => {
        expect(refusalVerdict(refused, accounts, SOON)).toBe(answer);
    });

    test("holds every account it covers, the newest word on each deciding", () => {
        const line = at(5_000, week(100, 20, ROUNDED));
        const accounts = [{ account: "a", usage: line }, { account: "b", usage: at(2_000, week(30)) }];
        const limit = refusal({ account: "a", resetsAt: 20 });
        const states = (refusals: readonly ProviderRefusal[], now = 9_999) => Object.fromEntries(serviceStates(accounts, refusals, undefined, now));
        expect(states([refusal({ kind: "auth", account: "b", at: 3_000 }), limit])).toEqual({ a: spent(20), b: RECONNECT });
        expect(states([limit, refusal({ kind: "auth", account: "a", at: 6_000 })])["a"]).toEqual(RECONNECT);
        // A spent allowance refused after a refused sign-in says the sign-in worked.
        expect(states([refusal({ kind: "auth", account: "a", at: 500 }), limit])["a"]).toEqual(spent(20));
        expect(states([limit], 20_000)["a"]).toEqual({ kind: "unknown" });
    });

    // Two models refused on two pools both read spent, where the picker and the rail each kept one of the two.
    test("is laid on the account beside every other standing over it", () => {
        const reading = at(500, fiveHours(10, 7_000), week(40, 8_000, OPUS_SLICE));
        const refusals = [refusal({ model: "claude-opus-5-5" }), refusal({ model: "claude-sonnet-5", at: 2_000, resetsAt: 7_000 })];
        expect(stateOf(reading, refusals, "claude-opus-5-5")).toEqual(spent(8_000, "Opus"));
        expect(stateOf(reading, refusals, "claude-sonnet-5")).toEqual(spent(7_000));
    });

    // Codex's usage endpoint kept reading room while every turn was refused "try again at 3:38 PM".
    test("naming the provider's own reset stands until that instant, whatever a later reading says", () => {
        const room = at(2_000, fiveHours(0));
        const until = refusal({ account: "a", resetsAt: 10 });
        expect([verdict(until, room, 9_999), verdict(until, room, 10_000)]).toEqual(["standing", "answered"]);
        expect(stateOf(room, [until], undefined, 9_999)).toEqual(spent(10));
        // With one account there is no doubt whose a nameless one was.
        expect(verdict(refusal({ resetsAt: 10 }), room, 9_999)).toBe("standing");
    });

    // 2026-10-19: one routed refusal named no account and held three Codex accounts spent for a day, two of them free ones
    // reading 0% used.
    test("naming no account is answered on each by its own reading of room since, whatever it named", () => {
        const [filed, now, until] = [Date.parse("2026-10-19T13:53:35Z"), Date.parse("2026-10-20T09:22:10Z"), seconds("2026-10-20T13:53:00Z")];
        const codex = refusal({ at: filed, model: "gpt-6.1-sol", resetsAt: until, unmetered: true });
        const read = (measuredAt: number): ServiceFacts[] => [{ account: "free", usage: at(measuredAt, month(0)) }, { account: "team", usage: at(measuredAt, fiveHours(0), week(0)) }];
        const [freeBefore, teamBefore] = read(filed - 1);
        const [freeSince, teamSince] = read(now - 7_000);
        expect(refusalVerdict(codex, [freeSince!, teamSince!], now)).toBe("answered");
        expect(Object.fromEntries(serviceStates([freeBefore!, teamSince!], [codex], undefined, now))).toEqual({ free: spent(until), team: ready(100, undefined, "paced") });
        expect([now, until * 1000].map((instant) => refusalVerdict(codex, [freeBefore!, teamBefore!], instant))).toEqual(["standing", "answered"]);
    });

    // An admin's allowance (Cursor's team spend limit). 2026-12-03: one weekly window opening after it read it as renewed.
    test("of an allowance no reading measures stands against its account's own windows, renewed or not", () => {
        const now = Date.parse("2026-11-14T09:00:00Z");
        const [filed, instant] = [Date.parse("2026-11-12T20:59:22Z"), seconds("2026-11-18T14:21:08Z")];
        const renewed = at(now - 60_000, fiveHours(36, now / 1000 + HOUR), week(30, now / 1000 + 6 * DAY));
        const credit = refusal({ account: "a", unmetered: true, at: filed, resetsAt: instant });
        expect(verdict(credit, renewed, now)).toBe("standing");
        expect(stateOf(renewed, [credit], undefined, now)).toMatchObject(spent(instant));
        expect(verdict({ ...credit, unmetered: undefined }, renewed, now)).toBe("answered");
        expect(verdict({ ...credit, resetsAt: undefined }, renewed, now)).toBe("standing");
        expect(verdict(credit, renewed, instant * 1000)).toBe("answered");
    });

    // 2026-12-03: the contradiction outranked a newer refusal too, so an account read ready to be tried and was refused again.
    test("filed after a turn answered on a full pool proves that pool empty again; one filed before does not", () => {
        const flash = "gemini-3.8-flash-high";
        const contradicted: AccountUsage = { ...at(1_000, gemini(100, 9_000), thirdParty(30, 9_000)), contradicted: { at: 2_000, model: flash } };
        const on = (over: Partial<ProviderRefusal>) => stateOf(contradicted, [refusal({ model: flash, account: "a", ...over })], flash);
        expect(on({ at: 3_000 })).toEqual(spent(9_000, "Gemini models"));
        expect(on({ at: 3_000, resetsAt: 9_500, poolUnpublished: true })).toMatchObject(spent(9_500));
        expect(on({ at: 1_500 })).toEqual(ready(0, 9_000));
        expect(on({ at: 3_000, model: "claude-opus-4-6-thinking" })).toEqual(ready(0, 9_000));
    });

    // 2026-12-25: Kimi refused on its month while the reading measured only five hours at 75%, and the held turn was re-run
    // into the same refusal every few seconds.
    test("naming its pool by length is answered only by a reading of a pool that long", () => {
        const monthly = refusal({ account: "a", model: "kimi-k3.1-pro", poolPeriodSeconds: MONTH });
        const session = fiveHours(75, 9_000);
        const stateWith = (...meters: MeterSpec[]) => stateOf(at(2_000, ...meters), [monthly], "kimi-k3.1-pro");
        const resetWith = (...meters: MeterSpec[]) => refusedPoolReset(monthly, [{ account: "a", usage: at(500, ...meters) }]);
        expect(stateWith(session)?.kind).toBe("spent");
        // The five hours' reset is not when it ends.
        expect(stateWith(session)).not.toMatchObject({ reopensAt: 9_000 });
        expect(resetWith(session)).toBeUndefined();
        expect(resetWith(session, month(60, 90_000))).toBe(90_000);
        expect(stateWith(session, month(100, 90_000))).toMatchObject(spent(90_000));
        // Of whatever 28 to 31 days the provider states; and a window whose length nothing states may be the one named.
        expect(stateWith(session, month(40, 90_000, { periodSeconds: 31 * DAY }))?.kind).toBe("ready");
        expect(stateWith({ group: PLAN, utilization: 40, resetsAt: 9_000 })?.kind).toBe("ready");
    });

    test("applies to the models its pool gates, and to every model where it is of the account itself", () => {
        const now = Date.parse("2026-12-17T13:44:00Z");
        const accounts = [{ account: "a", usage: at(now - 5_000, gemini(0), thirdParty(0)) }];
        const opus = refusal({ account: "a", model: "claude-opus-5-5-high", at: now - 10_000, resetsAt: now / 1000 + 5 * HOUR });
        const applies = (refused: ProviderRefusal, id: string) => refusalAppliesToModel(refused, accounts, { id }, now);
        expect(["claude-opus-5-5-high", "claude-sonnet-5-5-high", "gemini-4-neon"].map((id) => applies(opus, id))).toEqual([true, true, false]);
        expect(applies(refusal({ kind: "auth", account: "a" }), "gemini-4-neon")).toBe(true);
        expect(applies(own, "gemini-4-neon")).toBe(true);
    });
});

// 2026-10-20: a spent allowance the provider gave no instant for stood past the reset every surface showed, until the next
// reading landed. So it is stamped with the reset of the pool it was refused in, and ends there everywhere at once.
describe("a refusal naming no instant", () => {
    const resetOf = (refused: ProviderRefusal, ...readings: AccountUsage[]) => refusedPoolReset(refused, readings.map((reading, index) => ({ account: `${"ab"[index]}`, usage: reading })));

    test("is stamped with the reset of the pool its model spends on its account, the soonest where it named none", () => {
        const [soon, later] = [at(500, fiveHours(96, 10)), at(500, fiveHours(96, 50))];
        const opus = at(500, fiveHours(20, 10), week(99, 70, OPUS_SLICE));
        expect(resetOf(refusal(), later, soon)).toBe(10);
        expect(resetOf(refusal({ account: "a" }), later, soon)).toBe(50);
        expect(resetOf(refusal({ model: "claude-opus-4-6" }), opus)).toBe(70);
        expect(resetOf(refusal({ model: "claude-haiku-4-5" }), opus)).toBe(10);
        const reading = at(500, fiveHours(96, 10));
        // That reset was over before the refusal came; the provider named its own; and what no reading measures.
        for (const over of [{ at: 20_000 }, { resetsAt: 5 }, { unmetered: true }, { byHand: true }, { kind: "entitlement" }, { account: "gone" }] as const) {
            expect(resetOf(refusal(over), reading), JSON.stringify(over)).toBeUndefined();
        }
        expect(resetOf(refusal(), at(500, month(96)))).toBeUndefined();
    });

    test("ends at its stamp, even once the reading has lapsed that pool and another binds", () => {
        const filling = at(500, fiveHours(96, 10), week(40, 900));
        const lapsed = at(500, fiveHours(0, undefined, { lapsedAt: 10 }), week(40, 900));
        const filed = refusal({ account: "a", poolResetsAt: 10 });
        expect(stateOf(filling, [filed], undefined, 9_999)).toEqual(spent(10));
        expect(stateOf(lapsed, [filed], undefined, 10_000)).toEqual(ready(60, 900, "closing"));
        // Unstamped, it stands until a reading answers it.
        expect(verdict(refusal({ account: "a" }), filling, 9e12)).toBe("standing");
    });

    // 2026-10-21: once the five-hour window reopened the weekly pool read a rounded 100, no proof of empty, and the passed
    // stamp ended the refusal anyway: every turn let through was refused again.
    test("is not ended by its stamp where a reading since says its pool is still at the line", () => {
        const [reset, weekly] = [1_800_000_000, 1_800_259_200];
        const stamped = refusal({ account: "a", at: 1_799_990_000_000, poolResetsAt: reset });
        const now = (reset + 700) * 1000;
        const since = (used: number) => at((reset + 600) * 1000, fiveHours(4, reset + 18_000, ROUNDED), week(used, weekly, ROUNDED));
        expect(stateOf(since(100), [stamped], undefined, now)).toEqual(spent(weekly));
        expect(stateOf(since(60), [stamped], undefined, now)).toMatchObject(ready(40));
        expect(stateOf(at(1_799_989_000_000, fiveHours(98, reset, ROUNDED), week(97, weekly, ROUNDED)), [stamped], undefined, now)).toEqual(ready(3, weekly, "paced"));
    });

    // 2026-12-03: Google's summary stopped naming its Gemini pool, and that next reading brought a Gemini refusal its stamp
    // had ended back, spent with no reopening.
    test("is held past its stamp only by a reading of the pool its model spends", () => {
        const reset = 1_800_000_000;
        const flash = "gemini-3.8-flash-high";
        const stamped = refusal({ account: "a", model: flash, at: (reset - HOUR) * 1000, poolResetsAt: reset });
        const now = (reset + 1_800) * 1000;
        const claudeAlone: AccountUsage = { ...at((reset + 600) * 1000, thirdParty(20, reset + 3 * DAY)), uncovered: [flash] };
        expect(stateOf(claudeAlone, [stamped], flash, now)).toEqual({ kind: "unknown" });
        expect(verdict(stamped, at((reset + 600) * 1000, thirdParty(20), gemini(100, reset + WEEK)), now)).toBe("standing");
    });
});

/* 2026-11-14: Codex refused GPT 6.1 Sol naming a reset neither polled window had. Pinned on the weekly window, which gates
   every model, it held every Codex model for four days. So which pool a refusal's instant belongs to is worked out from the
   reading beside it as it is filed (refusedPoolOf), and only for one left unresolved from what a reading since publishes. */
describe("the pool a refusal's instant belongs to", () => {
    const filed = Date.parse("2026-11-12T20:59:22Z");
    const instant = seconds("2026-11-18T14:21:08Z");
    const now = Date.parse("2026-11-14T09:00:00Z");
    const [SOL, LUNA] = ["gpt-6.1-sol", "gpt-6-luna"];
    const sol = refusal({ account: "a", model: SOL, resetsAt: instant, at: filed });
    const codex = (measuredAt: number, weekly: number, used = 30) => at(measuredAt, fiveHours(36, Math.floor(measuredAt / 1000) + HOUR), week(used, weekly));
    const since = (weekly: number, used?: number) => codex(now - 60_000, weekly, used);
    const filing = (...meters: MeterSpec[]) => [{ account: "a", usage: at(filed - 60_000, ...meters) }];
    const [renewal, elsewhere] = [now / 1000 + 6 * DAY, Math.floor(filed / 1000) + 5 * DAY];

    test.each<[string, AccountUsage, ReturnType<typeof refusedInstant>, AccountState, AccountState]>([
        ["a published window's reset: that window's, for every model", since(instant + 60), "published", spent(instant), spent(instant)],
        ["a window opened since, with room: renewed early, and over", since(renewal), "renewed", ready(64, renewal, "paced"), ready(64, renewal, "paced")],
        ["no window's reset: a pool of the refused model alone", since(elsewhere), "unpublished", spent(instant, "GPT 6.1 Sol"), ready(64, elsewhere, "paced")],
        ["nothing read since: the pool the model spends", codex(filed - 1, elsewhere), "unjudged", spent(instant), spent(instant)],
    ])("unresolved, it is judged by a reading since: %s", (_name, reading, judged, onSol, onLuna) => {
        expect(refusedInstant(sol, reading)).toBe(judged);
        expect([stateOf(reading, [sol], SOL, now), stateOf(reading, [sol], LUNA, now)]).toEqual([onSol, onLuna]);
    });

    test("is resolved as it is filed, to the pool resetting at it or to one of its own", () => {
        expect(refusedPoolOf(sol, filing(fiveHours(36, filed / 1000 + HOUR), week(30, instant + 60)))).toEqual({ pool: "plan:7d" });
        expect(refusedPoolOf(sol, filing(fiveHours(36, filed / 1000 + HOUR), week(30, elsewhere)))).toEqual({ poolUnpublished: true });
        // The fullest of the pools resetting then, so a model's own slice holds that model alone.
        const claude = filing(fiveHours(20, filed / 1000 + HOUR), week(60, instant), week(100, instant, OPUS_SLICE));
        const opus = stampedRefusal({ ...sol, model: "claude-opus-5-5" }, claude);
        expect(opus.pool).toBe("plan:7d:opus");
        expect(stateOf(claude[0]!.usage, [opus], "claude-haiku-5", filed)).toEqual(ready(40, instant, "paced"));
        expect(stateOf(claude[0]!.usage, [opus], "claude-opus-5-5", filed)).toEqual(spent(instant, "Opus"));
    });

    test("is left unresolved where the reading beside it cannot say", () => {
        const beside = filing(fiveHours(36, filed / 1000 + HOUR), week(30, instant + 60));
        for (const over of [{ unmetered: true }, { byHand: true }, { kind: "entitlement" }, { account: "gone" }, { resetsAt: undefined }] as const) {
            expect(refusedPoolOf({ ...sol, ...over }, beside), JSON.stringify(over)).toEqual({});
        }
        // Naming no account: resolved where the provider has only the one, never across several whose pools may differ.
        const { account: _account, ...nameless } = sol;
        expect(refusedPoolOf(nameless, beside)).toEqual({ pool: "plan:7d" });
        expect(refusedPoolOf(nameless, [...beside, { account: "b", usage: beside[0]!.usage }])).toEqual({});
        // The instant may be the reset of a pool that publishes none, or no length, or whose window had closed by then.
        const other = week(30, instant - 2 * DAY);
        expect(refusedPoolOf(sol, filing(fiveHours(0), other))).toEqual({});
        expect(refusedPoolOf(sol, filing({ group: PLAN, id: "plan:tangelo", utilization: 30, resetsAt: instant - 2 * DAY }))).toEqual({});
        expect(refusedPoolOf(sol, [{ account: "a", usage: at(filed - 6 * HOUR * 1000, fiveHours(90, filed / 1000 - 600), other) }])).toEqual({});
        expect(refusedPoolOf(sol, filing(fiveHours(0), week(30, instant)))).toEqual({ pool: "plan:7d" });
    });

    test("once resolved holds that pool and no other, however a reading since would be read", () => {
        const [weekly, unpublished] = [{ ...sol, pool: "plan:7d" }, { ...sol, poolUnpublished: true as const }];
        // 40 minutes off: outside the half hour that names one reset, so unresolved it would be read as Sol's own.
        const moved = since(instant + 40 * 60);
        expect([stateOf(moved, [sol], LUNA, now), stateOf(moved, [weekly], LUNA, now)]).toEqual([ready(64, instant + 40 * 60, "paced"), spent(instant)]);
        // On the instant by chance: unresolved it would hold every model.
        const chance = since(instant + 60);
        expect([stateOf(chance, [sol], LUNA, now), stateOf(chance, [unpublished], LUNA, now)]).toEqual([spent(instant), ready(64, instant + 60, "paced")]);
        expect(stateOf(chance, [unpublished], SOL, now)).toEqual(spent(instant, "GPT 6.1 Sol"));
    });

    test("is answered early once its pool renewed with room, not while it is full again or no reading names it", () => {
        for (const refused of [{ ...sol, pool: "plan:7d" }, { ...sol, poolUnpublished: true as const }]) {
            expect([verdict(refused, since(renewal), now), verdict(refused, since(renewal, 100), now)]).toEqual(["answered", "standing"]);
        }
        expect(verdict({ ...sol, pool: "plan:7d-retired" }, since(renewal), now)).toBe("standing");
    });

    // 2026-12-17: a refusal on a retired Gemini pool held every Gemini model on the fresh one that replaced it.
    test("on a pool the reading no longer names holds its model alone, unless a pool still resets at its instant", () => {
        const retired = refusal({ account: "a", model: "gemini-4-hydrogen-high", at: filed, resetsAt: instant, pool: "gemini:retired" });
        const on = (reset: number, model: string) => stateOf(at(now - 5_000, gemini(0, reset)), [retired], model, now);
        expect(on(renewal, "gemini-4-neon")).toEqual(ready(100, renewal));
        expect(on(renewal, "gemini-4-hydrogen-high")).toEqual(spent(instant, "Gemini 4 Hydrogen High"));
        expect(on(instant + 60, "gemini-4-neon")).toEqual(spent(instant, "Gemini models"));
        // One stored under a pool's key from before groups still pins that pool.
        const legacy = { ...retired, pool: "google:gemini-weekly" };
        expect(stateOf(at(now - 5_000, gemini(10, instant + 40 * 60)), [legacy], "gemini-4-neon", now)).toEqual(spent(instant, "Gemini models"));
    });

    /* 2026-12-25: a Claude account refused at 02:01 "until 04:30" was reset by its owner on claude.ai at 02:05, and read 0%
       left through three re-measures: a five-hour window nobody has spent in publishes no reset. */
    test("is over at the first reading of the window closed or reopened, not of the one it was refused in", () => {
        const refusedAt = Date.parse("2026-12-25T02:01:01Z");
        const [reopens, weekly, later] = [seconds("2026-12-25T04:30:00Z"), seconds("2026-12-27T03:00:00Z"), Date.parse("2026-12-25T02:06:40Z")];
        const claude = (measuredAt: number, used: number, reset?: number) => at(measuredAt, week(0, weekly, ROUNDED), fiveHours(used, reset, ROUNDED));
        const held = stampedRefusal(refusal({ account: "a", model: "claude-opus-5-6", resetsAt: reopens, at: refusedAt }), [{ account: "a", usage: claude(refusedAt - 15_000, 100, reopens) }]);
        const on = (reading: AccountUsage) => stateOf(reading, [held], "claude-opus-5-6", later);
        expect(held.pool).toBe("plan:5h");
        expect(on(claude(later - 50_000, 0))).toEqual(ready(100, weekly, "closing"));
        // Claude counts a window from the ten minutes it opened in, so it can seem to open just before the refusal.
        expect(on(claude(later - 5_000, 3, seconds("2026-12-25T07:00:00Z")))).toEqual(ready(97, weekly, "closing"));
        // Room in the very window refused, a reading from before, and use beside no reset, which is a reading that lost it.
        for (const reading of [claude(later - 5_000, 97, reopens), claude(refusedAt - 1, 0), claude(later - 5_000, 40)]) {
            expect(on(reading)).toEqual(spent(reopens));
        }
    });
});

// 2026-12-18: one agent's turn on an image model Google had retired was refused on five accounts, and drawn as an allowance
// at 0% beside Gemini's own for a week.
test("a model the provider retired or switched off is nobody's to serve, and its refusal no allowance of the account's", () => {
    const now = Date.parse("2026-12-24T14:00:00Z");
    const reset = now / 1000 + 80_000;
    const live = at(now, gemini(40, now / 1000 + WEEK));
    const read: AccountUsage = { ...live, retiredModels: ["paper-volcano-eap", "gemini-2.5-flash"] };
    const volcano = refusal({ account: "a", at: now - DAY * 1000, model: "paper-volcano-eap", resetsAt: reset });
    const drawn = (reading: AccountUsage) => windowsOf(judgedReading(reading, [volcano])).map((entry) => entry.id);
    expect([drawn(read), drawn(live)]).toEqual([["gemini:7d"], ["gemini:7d", "refused:paper-volcano-eap"]]);
    // By exact id: the words of a retired model run through a live one's name too.
    expect(stateOf(read, [volcano], "gemini-2.5-flash", now)).toMatchObject({ kind: "blocked", fix: "plan" });
    expect(stateOf(read, [volcano], "gemini-2.5-flash-lite", now)?.kind).toBe("ready");
    const inPool = refusal({ account: "a", at: now + 1, model: "gemini-2.5-flash", resetsAt: reset, pool: "gemini:7d" });
    expect(windowById(judgedReading(read, [inPool]), "gemini:7d")).toMatchObject({ utilization: 100, resetsAt: reset });
    const free: AccountUsage = { groups: [], measuredAt: now, unavailableModels: { models: ["claude", "gpt"] } };
    expect(stateOf(free, [], "claude-opus-5-5", now)).toMatchObject({ kind: "blocked", fix: "plan" });
    expect(stateOf(free, [], "gemini-4-hydrogen", now)).toEqual({ kind: "unknown" });
});

describe("what a provider's accounts serve together", () => {
    // 2026-10-13: Sol subagents were spawned onto a Codex whose every account was refused.
    test("a model is spent only when no account can serve it, and back with the first", () => {
        const room = at(5_000, fiveHours(30, 9_000));
        const accounts = [{ account: "a", usage: room }, { account: "b", usage: room }];
        const [a, b] = [refusal({ account: "a", resetsAt: 8_000, at: 6_000 }), refusal({ account: "b", resetsAt: 7_000, at: 6_000 })];
        const capacity = (fleet: ServiceFacts[], ...refusals: ProviderRefusal[]) => fleetCapacity(fleet, refusals, { id: "sol" }, 6_000_000);
        expect(capacity(accounts, a, b)).toEqual({ kind: "spent", accounts: 2, reopensAt: 7_000, pool: undefined });
        expect(capacity(accounts, a)).toEqual({ kind: "serving", serving: 1, accounts: 2, roomMeasuredAt: 5_000 });
        // An account nothing has measured may still answer.
        expect(capacity([...accounts, { account: "c" }], a, b)).toMatchObject({ kind: "serving", serving: 1, accounts: 3 });
        expect(capacity([], a)).toEqual({ kind: "unknown" });
        // A plan that publishes no reading (Cursor's) is spent for the model refused, and only that one.
        expect(capacity([{ account: "a" }], refusal({ account: "a", model: "sol" })).kind).toBe("spent");
        expect(capacity([{ account: "a" }], refusal({ account: "a", model: "other" })).kind).toBe("serving");
        expect(capacity([{ account: "a" }], refusal({ account: "a", kind: "entitlement" })).kind).toBe("spent");
    });

    // 2026-11-19: two ChatGPT Free sign-ins read 100% left while only the spent Team one ran Sol, and the held turn went
    // round every two minutes.
    test("an account whose plan does not include a model is outside that model's fleet, and only that model's", () => {
        const now = 6_000_000;
        const free = at(5_000, month(0, 9_000_000));
        const accounts: ServiceFacts[] = [
            { account: "free", usage: free, models: ["luna"] },
            { account: "team", usage: at(5_000, fiveHours(100, 9_000)), models: ["sol", "luna"] },
        ];
        const kindOf = (model: string | undefined, facts = accounts) => serviceStates(facts, [], model === undefined ? undefined : { id: model }, now).get("free");
        expect(kindOf("sol")).toMatchObject({ kind: "blocked", fix: "plan" });
        expect(fleetCapacity(accounts, [], { id: "sol" }, now)).toMatchObject({ kind: "spent", accounts: 1, reopensAt: 9_000 });
        expect(fleetCapacity(accounts, [], { id: "luna" }, now)).toMatchObject({ kind: "serving", serving: 1, accounts: 2 });
        // A model no account lists under this id (an alias, a suffix) judges nobody, nor does a missing list.
        expect([kindOf(undefined)?.kind, kindOf("sol-high")?.kind, kindOf("sol", [{ account: "free", usage: free }, accounts[1]!])?.kind]).toEqual(["ready", "ready", "ready"]);
        // The provider's own word on one account outranks any listing.
        const refused: ServiceFacts[] = [{ account: "free", usage: free, models: ["sol"], refusedModels: ["sol"] }, { account: "full", usage: free }];
        expect(kindOf("sol", refused)).toMatchObject({ kind: "blocked", fix: "plan" });
        expect(kindOf("luna", refused)?.kind).toBe("ready");
        expect(fleetCapacity(refused, [], { id: "sol" }, now)).toMatchObject({ kind: "serving", serving: 1, accounts: 1 });
    });

    // 2026-11-08: the translator tried five of 31 Google accounts per send, all spent, never the one with room, and each
    // refusal, filed under no account, pinned them all full until the re-read it forced landed seconds later.
    test("refusals naming their accounts hold a fleet steady across the re-read they force", () => {
        const refusedAt = Date.parse("2026-11-08T11:11:45Z");
        const reread = refusedAt + 5_000;
        const back = seconds("2026-11-14T12:04:18Z");
        const opus = "claude-opus-4-6-thinking";
        const tried = ["tried-0", "tried-1", "tried-2"];
        const fleet = (measuredAt: number): ServiceFacts[] => [
            ...[...tried, "untried"].map((account) => ({ account, usage: at(measuredAt, thirdParty(100, back), gemini(100, back)) })),
            { account: "roomy", usage: at(measuredAt, thirdParty(0, back), gemini(20, back)) },
        ];
        const refused = tried.map((account) => refusal({ account, at: refusedAt, model: opus, resetsAt: back }));
        for (const accounts of [fleet(refusedAt - 30_000), fleet(reread)]) {
            expect(fleetCapacity(accounts, refused, { id: opus }, reread)).toMatchObject({ kind: "serving", serving: 1, accounts: 5 });
            expect(serviceStates(accounts, refused, { id: opus }, reread).get("tried-0")).toEqual(spent(back, "Claude and GPT models"));
        }
    });

    // The translator's per-model benches are the provider's refusals of each account it tried, with the provider's instant.
    test("a translator's per-model bench holds its account spent on that model's pool alone, until the provider's instant", () => {
        const now = Date.parse("2026-11-08T11:12:00Z");
        const back = seconds("2026-11-14T12:03:41Z");
        const opus = "claude-opus-4-6-thinking";
        const benched: ServiceFacts = { account: "a", usage: at(now - 1_000, thirdParty(0), gemini(20)), cooldowns: [{ model: opus, until: back }] };
        const on = (model: string, instant = now, refusals: ProviderRefusal[] = []) => serviceStates([benched], refusals, { id: model }, instant).get("a");
        expect(on(opus)).toEqual(spent(back, "Claude and GPT models"));
        expect(on("gemini-3.8-flash-high")).toEqual(ready(80));
        expect(on(opus, back * 1000)).toEqual(ready(100));
        expect(on(opus, now, [refusal({ kind: "auth", account: "a", at: now })])).toEqual(RECONNECT);
    });

    test("a provider's picture is valid until the soonest instant the clock alone changes any of it", () => {
        const now = Date.parse("2026-11-19T12:00:00Z");
        const s = now / 1000;
        const validUntil = (over: Partial<ServiceFacts> = {}, refusals: ProviderRefusal[] = [], switchOffs?: Record<string, number[]>) => {
            const facts: ServiceFacts[] = [{ account: "a", usage: at(now - 60_000, fiveHours(30, s + 7_200), week(20, s + DAY)), ...over }];
            return capacityValidUntil(facts, serviceStates(facts, refusals, undefined, now), refusals, switchOffs, now);
        };
        expect(validUntil()).toBe((s + 7_200) * 1000);
        expect(validUntil({}, [refusal({ account: "a", at: now - 1_000, resetsAt: s + 600 })])).toBe((s + 600) * 1000);
        expect(validUntil({ cooling: { until: s + 300 } })).toBe((s + 300) * 1000);
        expect(validUntil({}, [], { a: [now - FLAPPING_WINDOW_MS + 120_000] })).toBe(now + 120_000);
        // 80% of a week left starts closing with 0.4 of it to go, an hour from here.
        expect(validUntil({ usage: at(now - 60_000, week(20, s + 0.4 * WEEK + HOUR)) })).toBe((s + HOUR) * 1000);
        expect(validUntil({ usage: undefined }, [refusal({ resetsAt: s - 1 })])).toBeUndefined();
    });
});

describe("which account an unnamed turn takes", () => {
    const now = 1_800_000_000;
    const UNREAD: AccountState = { kind: "unknown" };
    const SEATLESS: AccountState = { kind: "blocked", fix: "admin", reason: "no seat" };
    const pick = (states: Record<string, AccountState>, flapping: readonly string[]) => {
        const entries = Object.entries(states).map(([id, state]) => ({ id, state, flapping: flapping.includes(id) }));
        return [preferredAccount(entries)?.id, bestWithRoom(entries)?.id];
    };
    test("Google's free tier only wins on models it serves, including a listed model awaiting a quota refresh", () => {
        const flash = "gemini-2.5-flash";
        const lite = "gemini-2.5-flash-lite";
        const paid: ServiceFacts = { account: "paid", usage: usage(gemini(0), thirdParty(0)), models: [flash, lite, "claude-opus"] };
        const free: AccountUsage = { ...usage(gemini(99)), freeTier: true, disabledModels: [flash], unavailableModels: { models: ["claude", "gpt"] } };
        const selected = (id: string, reading: AccountUsage, models?: string[]) => {
            const accounts = [paid, { account: "free", usage: reading, models }];
            const states = serviceStates(accounts, [], { id }, SOON);
            return preferredAccount(accounts.map(({ account }) => ({ account, state: states.get(account)! })))?.account;
        };
        expect(selected(lite, free)).toBe("free");
        expect(selected(flash, free, [flash, lite])).toBe("paid");
        expect(selected("claude-opus", free, ["claude-opus"])).toBe("paid");
        expect(selected(lite, { ...free, freeTier: undefined })).toBe("paid");
        expect(selected(lite, { ...usage(gemini(100)), freeTier: true })).toBe("paid");
        expect(selected(lite, { ...usage(gemini(100, 1)), freeTier: true }, [lite])).toBe("free");
        expect(selected(lite, { ...usage(gemini(100, 1)), freeTier: true })).toBe("paid");
    });

    // The account a fresh turn takes, then the one a refused turn moves to, which needs proven room: two accounts at the line
    // would otherwise hand it back and forth.
    test.each<[string, Record<string, AccountState>, (string | undefined)[], string[]]>([
        ["the most room", { SEATLESS, low: ready(5), high: ready(60) }, ["high", "high"], []],
        ["the caller's order on a tie", { first: ready(60), second: ready(60) }, ["first", "first"], []],
        ["an unread one before one at the line", { line: ready(0), UNREAD }, ["UNREAD", undefined], []],
        ["one at the line before a spent one", { spent: spent(), line: ready(0) }, ["line", undefined], []],
        ["a spent one before a blocked one", { SEATLESS, spent: spent() }, ["spent", undefined], []],
        // 2026-11-17: the most-room pick spent an account renewing in six days while another's 40% reset unspent that night.
        ["the one that renews first", { later: ready(70, now + 6 * DAY), sooner: ready(40, now + 10 * HOUR) }, ["sooner", "sooner"], []],
        ["not one nearly out, however soon it renews", { out: ready(NEARLY_OUT_ROOM, now + HOUR), later: ready(70, now + 6 * DAY) }, ["later", "later"], []],
        ["a known renewal over an unknown one", { unknown: ready(90), sooner: ready(40, now + 10 * HOUR) }, ["sooner", "sooner"], []],
        // 2026-12-30: how each allowance stands outranks its reset, whatever their room (spend-order.ts).
        ["one about to reset unspent, then a paced one, a weekly one and one whose five-hour window is short", { short: ready(40, now + HOUR, "short"), week: ready(90, now + 2 * HOUR), paced: ready(60, now + 3 * HOUR, "paced"), closing: ready(20, now + 4 * HOUR, "closing") }, ["closing", "closing"], []],
        ["a weekly one before one whose five-hour window is short", { short: ready(40, now + HOUR, "short"), week: ready(27, now + 6 * DAY) }, ["week", "week"], []],
        ["not one nearly out, however it stands", { out: ready(NEARLY_OUT_ROOM, now + HOUR, "closing"), short: ready(40, now + 6 * DAY, "short") }, ["short", "short"], []],
        ["the roomier of two renewing together", { less: ready(40, now + HOUR), more: ready(80, now + HOUR) }, ["more", "more"], []],
        // 2026-10-27: an account switched off, served for an evening with the most room, then switched off again.
        ["a steady one over a flapping one", { flapping: ready(90), steady: ready(5) }, ["steady", "steady"], ["flapping"]],
        ["a flapping one over a worse tier", { flapping: ready(90), UNREAD, line: ready(0) }, ["flapping", "flapping"], ["flapping"]],
    ])("%s", (_name, states, picks, flapping) => {
        expect(pick(states, flapping)).toEqual(picks);
    });

    // 2026-12-30: every new agent went to the account metered by the week alone, whose week reset eleven hours before the
    // other's, while the other's five-hour windows reset unspent.
    describe("between an account with a five-hour window and one metered by the week alone", () => {
        const placed = (fiveHour: { used: number; week: number; renewsIn: number }, weekAlone: { used: number; renewsIn: number }) => {
            const accounts: ServiceFacts[] = [
                { account: "weekAlone", usage: at(now * 1000, week(weekAlone.used, now + weekAlone.renewsIn * HOUR)) },
                { account: "fiveHour", usage: at(now * 1000, fiveHours(fiveHour.used, now + 2 * HOUR), week(fiveHour.week, now + fiveHour.renewsIn * HOUR)) },
            ];
            const states = serviceStates(accounts, [], { id: "claude-opus-5-6" }, now * 1000);
            return preferredAccount(accounts.map(({ account }) => ({ account, state: states.get(account)! })))?.account;
        };

        test.each([
            ["the five-hour one that day, though its week resets later", { used: 35, week: 30, renewsIn: 124 }, { used: 73, renewsIn: 113 }, "fiveHour"],
            ["the five-hour one with days left on a week still mostly full", { used: 0, week: 0, renewsIn: 168 }, { used: 40, renewsIn: 100 }, "fiveHour"],
            ["the weekly one once the five-hour window is past half", { used: 100 - PLENTY_LEFT + 1, week: 30, renewsIn: 60 }, { used: 73, renewsIn: 113 }, "weekAlone"],
            ["the weekly one once what is left of it would reset unspent", { used: 0, week: 30, renewsIn: 124 }, { used: 73, renewsIn: 22 }, "weekAlone"],
            ["the five-hour one again once the week is nearly spent before its reset", { used: 0, week: 30, renewsIn: 124 }, { used: 85, renewsIn: 22 }, "fiveHour"],
        ])("takes %s", (_name, fiveHour, weekAlone, picked) => {
            expect(placed(fiveHour, weekAlone)).toBe(picked);
        });
    });

    test("an allowance renews when the longest pool the turn spends resets, never when a five-hour one does", () => {
        const renews = (...meters: MeterSpec[]) => renewalOf(windowsOf(at(now * 1000, ...meters)));
        const session = fiveHours(90, now + HOUR);
        expect(renews(session, week(40, now + 50 * HOUR))).toBe(now + 50 * HOUR);
        expect(renews(session, week(40, now + 50 * HOUR), week(10, now + 30 * HOUR, OPUS_SLICE))).toBe(now + 30 * HOUR);
        // The weekly pool lapsed and nothing re-read it: what renews is unknown, not the five-hour reset.
        expect(renews(session, week(0, undefined, { lapsedAt: now }))).toBeUndefined();
        expect(renewalOf([])).toBeUndefined();
    });

    test("an account switched off twice within the week flaps, until the switch-offs age out", () => {
        const day = DAY * 1000;
        const today = now * 1000;
        const offs = { twice: [today - 3 * day, today - day], once: [today - day], apart: [today - 8 * day, today - day] };
        expect([...flappingAccounts(offs, today)]).toEqual(["twice"]);
        expect([...flappingAccounts(offs, today + FLAPPING_WINDOW_MS)]).toEqual([]);
    });
});

test("the windows a pick with no model weighs leave out a pool that gates nothing", () => {
    expect(gatingWindows(CLAUDE).map((entry) => entry.id)).toEqual(["plan:7d", "plan:7d:opus", "plan:5h"]);
});
