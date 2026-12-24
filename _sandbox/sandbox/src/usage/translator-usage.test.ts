import { geminiUsageFromPayload } from "./google/quota-summary.js";
import { windowsOf } from "@intentic/sandbox-contract/models/plan-pools";
import {
    authFileCooling,
    codexUsageFromPayload,
    codexUsageFromRateLimits,
    fetchTranslatorUsage,
    kimiUsageFromPayload,
    modelCooldowns,
} from "./translator-usage.js";

// Pins the mapping into AccountUsage: every named pool becomes its allowance group and window, utilization is always
// utilization, never remaining, and a missing field costs only that window.

test("maps every ChatGPT limit window to utilized percentages and reset instants", () => {
    const measuredAt = 1_800_000_000_000;
    const usage = codexUsageFromPayload(
        {
            rate_limit: {
                primary_window: { used_percent: 23, limit_window_seconds: 18_000, reset_after_seconds: 300 },
                secondary_window: { used_percent: "82", limit_window_seconds: 604_800, reset_at: 1_800_604_800 },
            },
            code_review_rate_limit: {
                primary_window: { used_percent: 7, limit_window_seconds: 18_000 },
            },
            additional_rate_limits: [
                {
                    limit_name: "GPT-5 Codex Spark",
                    rate_limit: { primary_window: { used_percent: 11, limit_window_seconds: 604_800 } },
                },
            ],
        },
        measuredAt,
    );

    expect(usage).toEqual({
        measuredAt,
        groups: [
            {
                id: "plan",
                gates: "all",
                windows: [
                    { id: "plan:7d", utilization: 82, resetsAt: 1_800_604_800, periodSeconds: 604_800, gates: "all" },
                    { id: "plan:5h", within: "plan:7d", utilization: 23, resetsAt: 1_800_000_300, periodSeconds: 18_000, gates: "all" },
                ],
            },
            // Named features no chat turn spends: shown in their own non-binding groups.
            {
                id: "code-review",
                label: "Code review",
                gates: "none",
                windows: [{ id: "code-review:5h", label: "Code review · 5-hour", utilization: 7, periodSeconds: 18_000, gates: "none" }],
            },
            {
                id: "additional:gpt-5-codex-spark",
                label: "GPT-5 Codex Spark",
                gates: "none",
                windows: [
                    { id: "additional:gpt-5-codex-spark:7d", label: "GPT-5 Codex Spark · Weekly", utilization: 11, periodSeconds: 604_800, gates: "none" },
                ],
            },
        ],
    });
});

// A spent plan returns one window, `limit_reached`, and a null secondary; the null must be skipped, not read as a
// second pool at 0%.
test("reads a fully spent ChatGPT plan from its single live window", () => {
    const measuredAt = 1_800_000_000_000;
    expect(
        codexUsageFromPayload(
            {
                rate_limit: {
                    allowed: false,
                    limit_reached: true,
                    primary_window: { used_percent: 100, limit_window_seconds: 604_800, reset_at: 1_786_019_642 },
                    secondary_window: null,
                },
                code_review_rate_limit: null,
                additional_rate_limits: null,
            },
            measuredAt,
        ),
    ).toEqual({
        measuredAt,
        groups: [{ id: "plan", gates: "all", windows: [{ id: "plan:7d", utilization: 100, resetsAt: 1_786_019_642, periodSeconds: 604_800, gates: "all" }] }],
    });
});

// The whole reason a 2% ring sat over a refused turn: a plan pool is gated `all` and says nothing about entitlement.
// ChatGPT publishes the missing fact as `model_usage`, and each unavailable model has to become a group of its own,
// scoped to that model, or the account's plan pool answers for it.
test("files a model the plan will not serve as its own spent group, gating that model alone", () => {
    const measuredAt = 1_800_000_000_000;
    const usage = codexUsageFromPayload(
        {
            rate_limit: {
                allowed: false,
                limit_reached: true,
                primary_window: { used_percent: 100, limit_window_seconds: 18_000, reset_at: 1_789_916_642 },
                secondary_window: { used_percent: 44, limit_window_seconds: 604_800, reset_at: 1_790_419_137 },
            },
            model_usage: {
                "gpt-6-astra": { available: false, available_at: "2026-09-20T15:04:03.154758Z", credits_would_enable: true },
                "gpt-5.6-terra": { available: true },
            },
        },
        measuredAt,
    );

    expect(usage).toEqual({
        measuredAt,
        groups: [
            {
                id: "plan",
                gates: "all",
                windows: [
                    { id: "plan:7d", utilization: 44, resetsAt: 1_790_419_137, periodSeconds: 604_800, gates: "all" },
                    { id: "plan:5h", within: "plan:7d", utilization: 100, resetsAt: 1_789_916_642, periodSeconds: 18_000, gates: "all" },
                ],
            },
            // Not `model:`: this is an entitlement, not a metered slice of the plan, and must not be labelled as one.
            {
                id: "entitlement:gpt-6-astra",
                label: "gpt-6-astra",
                gates: { models: ["gpt-6-astra"] },
                windows: [
                    {
                        id: "entitlement:gpt-6-astra",
                        label: "gpt-6-astra",
                        utilization: 100,
                        resetsAt: Math.floor(Date.parse("2026-09-20T15:04:03.154758Z") / 1000),
                        gates: { models: ["gpt-6-astra"] },
                    },
                ],
            },
        ],
    });
});

// Paid credits are never allowance (2026-12-13: an earlier reading filed a spent Team pool as open because credits stood
// behind it, so turns rolled onto paid credits unasked). The plan reads spent as it is; the credits are said apart.
describe("a spent ChatGPT plan with paid credits behind it", () => {
    const measuredAt = 1_800_000_000_000;
    const spentTeam = (extra: Record<string, unknown>) => ({
        plan_type: "team",
        rate_limit: {
            allowed: false,
            limit_reached: true,
            primary_window: { used_percent: 100, limit_window_seconds: 18_000, reset_at: 1_797_199_702 },
            secondary_window: { used_percent: 16, limit_window_seconds: 604_800, reset_at: 1_797_786_502 },
        },
        code_review_rate_limit: { primary_window: { used_percent: 100, limit_window_seconds: 18_000 } },
        rate_limit_reached_type: null,
        ...extra,
    });
    const plan = (usage: ReturnType<typeof codexUsageFromPayload>) => windowsOf(usage).map((window) => [window.id, window.utilization, window.rounded]);

    it("keeps the plan spent and marks the credits apart", () => {
        const usage = codexUsageFromPayload(spentTeam({ credits: { has_credits: true, unlimited: false, overage_limit_reached: false }, spend_control: { reached: false } }), measuredAt);
        expect(plan(usage)).toEqual([
            ["plan:7d", 16, undefined],
            ["plan:5h", 100, undefined],
            ["code-review:5h", 100, undefined],
        ]);
        expect(usage?.paidCredits).toBe(true);
    });

    it("reads an unlimited workspace the same way", () => {
        expect(codexUsageFromPayload(spentTeam({ credits: { has_credits: false, unlimited: true } }), measuredAt)?.paidCredits).toBe(true);
    });

    it("reads the app-server snapshot's credits too", () => {
        const usage = codexUsageFromRateLimits({ primary: { usedPercent: 100, windowDurationMins: 300 }, credits: { hasCredits: true, unlimited: false } }, measuredAt);
        expect(windowsOf(usage)[0]?.utilization).toBe(100);
        expect(usage?.paidCredits).toBe(true);
    });

    it.each([
        ["no credits", { credits: { has_credits: false, unlimited: false, overage_limit_reached: false } }],
        ["the overage cap reached", { credits: { has_credits: true, overage_limit_reached: true } }],
        ["the workspace's spend cap reached", { credits: { has_credits: true }, spend_control: { reached: true } }],
        ["no credits block at all", {}],
        ["a credits block of another shape", { credits: "plenty" }],
    ])("says no credits with %s", (_, extra) => {
        const usage = codexUsageFromPayload(spentTeam(extra), measuredAt);
        expect(plan(usage)?.[1]).toEqual(["plan:5h", 100, undefined]);
        expect(usage?.paidCredits).toBeUndefined();
    });
});

// A plan that publishes only a long allowance (ChatGPT free: one 30-day window, no per-model list) must not have an
// entitlement invented for it. Silence about a model is not a reading that it is unavailable.
test("files nothing per model when the plan publishes no per-model availability", () => {
    const measuredAt = 1_800_000_000_000;
    expect(
        codexUsageFromPayload(
            {
                plan_type: "free",
                rate_limit: { allowed: true, primary_window: { used_percent: 2, limit_window_seconds: 2_592_000 }, secondary_window: null },
                model_usage: {},
            },
            measuredAt,
        ),
    ).toEqual({
        measuredAt,
        groups: [{ id: "plan", gates: "all", windows: [{ id: "plan:1mo", label: "Monthly · all models", utilization: 2, periodSeconds: 2_592_000, gates: "all" }] }],
    });
});

test("inverts Google's remaining fractions and groups each named quota bucket", () => {
    const measuredAt = 1_800_000_000_000;
    const usage = geminiUsageFromPayload(
        {
            groups: [
                {
                    displayName: "Gemini Pro",
                    buckets: [
                        {
                            bucketId: "pro-five-hour",
                            displayName: "5-hour",
                            remainingFraction: 0.12,
                            resetTime: "2027-01-15T08:00:00Z",
                        },
                        { bucket_id: "pro-weekly", display_name: "Weekly", remaining_fraction: "75%" },
                    ],
                },
            ],
        },
        measuredAt,
    );

    expect(usage).toEqual({
        measuredAt,
        groups: [
            {
                id: "gemini",
                label: "Gemini Pro",
                gates: { models: ["gemini"] },
                windows: [
                    { id: "gemini:7d", label: "Gemini Pro · Weekly", utilization: 25, periodSeconds: 604_800, gates: { models: ["gemini"] } },
                    {
                        id: "gemini:5h",
                        within: "gemini:7d",
                        label: "Gemini Pro · 5-hour",
                        utilization: 88,
                        resetsAt: Date.parse("2027-01-15T08:00:00Z") / 1000,
                        periodSeconds: 18_000,
                        gates: { models: ["gemini"] },
                    },
                ],
            },
        ],
    });
});

// `remainingFraction: 0` is a real reading (fully exhausted), not missing data; guard against `??`/`||` discarding it.
test("treats an exhausted Google bucket as fully utilized rather than unmeasured", () => {
    expect(
        geminiUsageFromPayload({
            groups: [
                { displayName: "Gemini Models", buckets: [{ bucketId: "gemini-weekly", displayName: "Weekly Limit", remainingFraction: 0 }] },
                { displayName: "Third Party", buckets: [{ bucketId: "3p-weekly", displayName: "Weekly Limit", remainingFraction: 0 }] },
            ],
        })?.groups,
    ).toEqual([
        // Each group gates its own family.
        {
            id: "gemini",
            label: "Gemini Models",
            gates: { models: ["gemini"] },
            windows: [{ id: "gemini:7d", label: "Gemini Models · Weekly Limit", utilization: 100, periodSeconds: 604_800, gates: { models: ["gemini"] } }],
        },
        {
            id: "3p",
            label: "Third Party",
            gates: { models: ["claude", "gpt"] },
            windows: [{ id: "3p:7d", label: "Third Party · Weekly Limit", utilization: 100, periodSeconds: 604_800, gates: { models: ["claude", "gpt"] } }],
        },
    ]);
});

// Kimi sends used/limit as decimal-string counts, not percentages, so the mapping divides; the throttle (100/100) sits
// inside the plan pool (40/100).
test("maps a Kimi Code reading to its plan pool and its throttle", () => {
    const measuredAt = 1_800_000_000_000;
    expect(
        kimiUsageFromPayload(
            {
                limited: true,
                usage: { limit: "100", used: "40", remaining: "60", resetTime: "2026-08-07T07:16:02.549855Z" },
                limits: [
                    {
                        window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
                        detail: { limit: "100", used: "100", resetTime: "2026-07-31T22:16:02.549855Z" },
                    },
                ],
            },
            measuredAt,
        ),
    ).toEqual({
        measuredAt,
        groups: [
            {
                id: "plan",
                gates: "all",
                windows: [
                    { id: "plan:7d", utilization: 40, resetsAt: Math.floor(Date.parse("2026-08-07T07:16:02.549855Z") / 1000), periodSeconds: 604_800, gates: "all" },
                    { id: "plan:5h", within: "plan:7d", utilization: 100, resetsAt: Math.floor(Date.parse("2026-07-31T22:16:02.549855Z") / 1000), periodSeconds: 18_000, gates: "all" },
                ],
            },
        ],
    });
});

// An unnamed throttle length keeps its stated period token in its id and names its length rather than being dropped.
test("names a Kimi throttle this vocabulary has no shared kind for", () => {
    expect(
        windowsOf(
            kimiUsageFromPayload({
                limits: [{ window: { duration: 12, timeUnit: "TIME_UNIT_HOUR" }, detail: { limit: "50", used: "10" } }],
            }),
        ),
    ).toEqual([{ id: "plan:12h", label: "12-hour window", utilization: 20, periodSeconds: 43_200, gates: "all" }]);
});

// No usable window returns undefined, not zero; a Kimi pool with a zero limit is unmetered, not exhausted.
test("returns nothing when a payload carries no usable window", () => {
    expect(codexUsageFromPayload({ rate_limit: null })).toBeUndefined();
    expect(geminiUsageFromPayload({ groups: [] })).toBeUndefined();
    expect(geminiUsageFromPayload("not json")).toBeUndefined();
    expect(kimiUsageFromPayload({ usage: { limit: "0", used: "0" }, limits: [] })).toBeUndefined();
    expect(kimiUsageFromPayload("not json")).toBeUndefined();
});

// App-server pushes the same two windows as camelCase `primary`/`secondary` in minutes, mapped onto the same groups a
// pulled reading uses.
test("maps an app-server rate-limit snapshot onto the same windows as the pulled reading", () => {
    const measuredAt = 1_800_000_000_000;
    expect(
        codexUsageFromRateLimits(
            {
                limitId: "codex",
                primary: { usedPercent: 37, windowDurationMins: 300, resetsAt: 1_800_000_900 },
                secondary: { usedPercent: 91, windowDurationMins: 10_080, resetsAt: 1_800_604_800 },
            },
            measuredAt,
        ),
    ).toEqual({
        measuredAt,
        groups: [
            {
                id: "plan",
                gates: "all",
                windows: [
                    { id: "plan:7d", utilization: 91, resetsAt: 1_800_604_800, periodSeconds: 604_800, gates: "all" },
                    { id: "plan:5h", within: "plan:7d", utilization: 37, resetsAt: 1_800_000_900, periodSeconds: 18_000, gates: "all" },
                ],
            },
        ],
    });
    expect(codexUsageFromRateLimits({ primary: null, secondary: null })).toBeUndefined();
    expect(codexUsageFromRateLimits("not a snapshot")).toBeUndefined();
});

// 2026-11-19 / 2026-12-17: each reader states a window's length where the provider's answer says it
// (UsageWindow.periodSeconds), never guessing one from position or omitting a missing duration's position id.
test("a window's length is stated where the provider's answer says it, and nowhere else", () => {
    const codex = windowsOf(
        codexUsageFromPayload({
            rate_limit: {
                // A length the shared tokens spell out directly (`1d`), with the provider's own duration.
                primary_window: { used_percent: 10, limit_window_seconds: 86_400 },
                // No length at all: keeps `plan:secondary`, and nothing is stated.
                secondary_window: { used_percent: 20 },
            },
            model_usage: { "gpt-6-astra": { available: false } },
        }),
    );
    expect(codex.map((window) => [window.id, window.periodSeconds])).toEqual([
        ["plan:1d", 86_400],
        ["plan:secondary", undefined],
        ["entitlement:gpt-6-astra", undefined],
    ]);
    // A fractional duration is stated in whole seconds; a zero or negative one is no length and keeps its position id.
    expect(
        windowsOf(codexUsageFromRateLimits({ primary: { usedPercent: 5, windowDurationMins: 0.5 }, secondary: { usedPercent: 5, windowDurationMins: 0 } })).map(
            (window) => [window.id, window.periodSeconds],
        ),
    ).toEqual([
        ["plan:30s", 30],
        ["plan:secondary", undefined],
    ]);

    // Google's own `window` field outranks the bucket's names; a bucket naming no period states none and uses the group id.
    const google = windowsOf(
        geminiUsageFromPayload({
            groups: [
                {
                    displayName: "Claude and GPT models",
                    buckets: [
                        { bucketId: "3p-quota", displayName: "Limit Remaining", window: "weekly", remainingFraction: 0.5 },
                        { bucketId: "3p-burst", displayName: "Limit Remaining", remainingFraction: 0.5 },
                    ],
                },
            ],
        }),
    );
    expect(google.map((window) => [window.id, window.periodSeconds])).toEqual([
        ["3p:7d", 604_800],
        ["3p", undefined],
    ]);

    // A Kimi throttle whose window is in no unit the platform's enum names is a throttle of unknown length.
    expect(windowsOf(kimiUsageFromPayload({ limits: [{ window: { duration: 3, timeUnit: "TIME_UNIT_FORTNIGHT" }, detail: { limit: "10", used: "1" } }] }))).toEqual([
        { id: "plan:throttle", label: "Throttle", utilization: 10, gates: "all" },
    ]);
});

// The proxy's own bench of a credential, off its /auth-files listing: the one fact fresher than any reading.
test("reads the translator's bench of a credential, and nothing for one it is routing to", () => {
    expect(
        authFileCooling({ name: "a.json", unavailable: true, status_message: "quota exceeded", next_retry_after: "2027-01-15T08:10:00Z" }),
    ).toEqual({
        until: Date.parse("2027-01-15T08:10:00Z") / 1000,
        reason: "quota exceeded",
    });
    expect(authFileCooling({ name: "a.json", disabled: true })).toEqual({ reason: "disabled in the translator" });
    expect(authFileCooling({ name: "a.json", unavailable: false, status: "active" })).toBeUndefined();
    expect(authFileCooling({ name: "a.json" })).toBeUndefined();
});

// 2026-11-08: the proxy benches a credential per model once the provider refuses it there ("Individual quota reached",
// with its retry instant), and keeps routing its other models. Read whole, ten Google accounts refused on Opus read
// benched for Gemini too until the Opus instant six days out.
test("a credential benched only on some models is each model's spent allowance, never a bench of the whole", () => {
    const refused = {
        name: "antigravity-a.json",
        unavailable: true,
        status: "error",
        next_retry_after: "2026-11-14T12:03:41.30882214Z",
        cooldowns: [
            { scope: "model", model_key: "claude-opus-4-6-thinking", reason: "quota", retry_at: "2026-11-14T12:03:41.30882214Z" },
            { scope: "model", model_key: "gemini-3.8-flash-high", reason: "quota", retry_at: "2026-11-14T20:04:38.305556706Z" },
        ],
    };
    const before = Date.parse("2026-11-14T08:00:00Z");
    expect(modelCooldowns(refused, before)).toEqual([
        { model: "claude-opus-4-6-thinking", until: Math.floor(Date.parse("2026-11-14T12:03:41Z") / 1000) },
        { model: "gemini-3.8-flash-high", until: Math.floor(Date.parse("2026-11-14T20:04:38Z") / 1000) },
    ]);
    expect(authFileCooling(refused)).toBeUndefined();
    // A bench of the credential itself still benches it, and so does the operator's switch, model benches or not.
    expect(authFileCooling({ ...refused, cooldowns: [...refused.cooldowns, { scope: "auth", reason: "unauthorized" }] })).toMatchObject({
        until: Math.floor(Date.parse("2026-11-14T12:03:41Z") / 1000),
    });
    expect(authFileCooling({ ...refused, disabled: true })).toMatchObject({ reason: "disabled in the translator" });
    // A bench that is not a spent allowance, or names no instant or no model, is no model's allowance.
    expect(modelCooldowns({ name: "b.json", cooldowns: [{ scope: "model", model_key: "x", reason: "overloaded", retry_at: "2026-11-14T12:00:00Z" }] })).toEqual([]);
    expect(modelCooldowns({ name: "b.json", cooldowns: [{ scope: "model", model_key: "x", reason: "quota" }] })).toEqual([]);
    expect(modelCooldowns({ name: "b.json", cooldowns: [{ scope: "model", reason: "quota", retry_at: "2026-11-14T12:00:00Z" }] })).toEqual([]);
});

// 2026-11-14: the proxy benches a credential on every 429, a throttle's included, from a second up; each bench read as the
// account spent on that model until it ended, and Opus on Google flipped 27 accounts spent and back a minute later.
test("a bench ending within a retry's reach is the proxy backing off, no model's spent allowance", () => {
    const now = Date.parse("2026-11-14T20:12:49Z");
    const bench = (retryAt: string) => ({ name: "a.json", cooldowns: [{ scope: "model", model_key: "claude-opus-4-6-thinking", reason: "quota", retry_at: retryAt }] });
    expect(modelCooldowns(bench("2026-11-14T20:13:38Z"), now)).toEqual([]);
    expect(modelCooldowns(bench("2026-11-21T12:04:55Z"), now)).toEqual([
        { model: "claude-opus-4-6-thinking", until: Math.floor(Date.parse("2026-11-21T12:04:55Z") / 1000) },
    ]);
    // Resting on one model only, it is no bench of the whole credential either.
    expect(authFileCooling({ ...bench("2026-11-14T20:13:38Z"), unavailable: true, next_retry_after: "2026-11-14T20:13:38Z" })).toBeUndefined();
});

// What the proxy actually stamps on a rate-limited Google credential: the upstream 429 body, pretty-printed, ~700
// characters of it. The row that prints the reason gets the body's own sentence, never the body, and never a countdown
// that is stale the moment it is stored (the bench's `until` says when).
test("lifts the sentence out of a pasted upstream body, never the body itself", () => {
    const body = JSON.stringify({ error: { code: 429, message: "Individual quota reached. Please try again later. Resets in 70h35m49s." } }, undefined, 2);
    expect(authFileCooling({ name: "a.json", unavailable: true, status_message: body, next_retry_after: "2027-01-15T08:10:00Z" })).toEqual({
        until: Date.parse("2027-01-15T08:10:00Z") / 1000,
        reason: "Individual quota reached. Please try again later.",
    });
    // A body with no sentence in it leaves nothing, and the operator's switch still says what it is.
    const wordless = JSON.stringify({ error: { code: 500 } });
    expect(authFileCooling({ name: "a.json", disabled: true, status_message: wordless })).toEqual({ reason: "disabled in the translator" });
    expect(authFileCooling({ name: "a.json", unavailable: true, status_message: " quota exceeded \nstack trace" })).toEqual({
        reason: "quota exceeded",
    });
});

// Google's 403 for an account it wants its owner to confirm, as the proxy stamps it: the page to do that on rides in
// the ErrorInfo. The proxy's retry instant is dropped, since its retry fails until somebody verifies.
test("a credential Google wants verified carries the page to verify it on, and no wait", () => {
    const body = JSON.stringify(
        {
            error: {
                code: 403,
                message: "Verify your account to continue.",
                status: "PERMISSION_DENIED",
                details: [
                    {
                        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                        reason: "VALIDATION_REQUIRED",
                        metadata: { validation_url: "https://accounts.google.com/signin/continue?sarp=1" },
                    },
                ],
            },
        },
        undefined,
        2,
    );
    expect(authFileCooling({ name: "a.json", unavailable: true, status_message: body, next_retry_after: "2027-01-15T08:10:00Z" })).toEqual({
        reason: "Verify your account to continue.",
        verify: "https://accounts.google.com/signin/continue?sarp=1",
    });
});

// Google's answer for an account it wants verified, as the proxy's api-call relays it: the call itself succeeds, the
// upstream status and body ride inside. Folded into "no reading" it froze four accounts' numbers with nothing said.
// Each Google method gets its own answer (the method is the tail of the proxied URL), and every one asked is recorded.
const proxiedBy = (answer: (method: string) => { status: number; body: unknown }, asked: string[] = []): typeof fetch =>
    (async (_url: string, init?: RequestInit) => {
        const method = /"url":"[^"]*:(\w+)"/.exec(String(init?.body))?.[1] ?? "";
        asked.push(method);
        const { status, body } = answer(method);
        return Response.json({ status_code: status, body: JSON.stringify(body) });
    }) as unknown as typeof fetch;
const proxied = (statusCode: number, body: unknown): typeof fetch => proxiedBy(() => ({ status: statusCode, body }));

const GOOGLE_FILE = { name: "antigravity-a@example.com.json", provider: "antigravity", auth_index: "idx", project_id: "p-1" };

test("a refused quota read comes back with the provider's own sentence, not as nothing", async () => {
    const verify = {
        error: {
            code: 403,
            message: "Verify your account to continue.",
            status: "PERMISSION_DENIED",
            details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "VALIDATION_REQUIRED" }],
        },
    };
    const read = await fetchTranslatorUsage({ fetchFn: proxied(403, verify), managementUrl: "http://proxy", managementToken: "t", provider: "gemini", file: GOOGLE_FILE });
    expect(read).toEqual({ failure: "Verify your account to continue." });

    // No sentence to lift, and a pasted body is never one: the status stands in.
    const bare = await fetchTranslatorUsage({ fetchFn: proxied(500, { error: { message: "x".repeat(400) } }), managementUrl: "http://proxy", managementToken: "t", provider: "gemini", file: GOOGLE_FILE });
    expect(bare).toEqual({ failure: "HTTP 500" });

    const ok = await fetchTranslatorUsage({
        fetchFn: proxied(200, { groups: [{ displayName: "Gemini", buckets: [{ bucketId: "gemini-weekly", remainingFraction: 0.75 }] }] }),
        managementUrl: "http://proxy",
        managementToken: "t",
        provider: "gemini",
        file: GOOGLE_FILE,
    });
    expect(ok).toEqual({
        usage: expect.objectContaining({
            groups: [expect.objectContaining({ id: "gemini", windows: [expect.objectContaining({ id: "gemini:7d", utilization: 25 })] })],
        }),
    });
});

const proxiedGoogle = (answers: Record<string, { status: number; body: unknown }>, asked: string[]): typeof fetch =>
    proxiedBy((method) => answers[method] ?? { status: 404, body: { error: { message: "no such method" } } }, asked);

// Google's summary as it answered on 2026-10-19: the Claude and GPT group alone, spent, and no Gemini group at all.
const SUMMARY_WITHOUT_GEMINI = {
    groups: [
        {
            displayName: "Claude and GPT models",
            buckets: [{ bucketId: "3p-weekly", displayName: "Weekly Limit Remaining", resetTime: "2026-10-24T12:03:31Z", remainingFraction: 0 }],
        },
    ],
};
const futureIso = (offsetSeconds: number): string => new Date(Date.now() + offsetSeconds * 1000).toISOString();
const PER_MODEL = {
    models: {
        "gemini-3.8-flash-tiered": { quotaInfo: { remainingFraction: 0.25, resetTime: futureIso(3 * 86_400) } },
        "claude-opus-4-6-thinking": { quotaInfo: { resetTime: "2026-10-24T12:03:31Z" } },
    },
};

// Read off the summary alone, every Google account showed one spent pool, which read as the whole account spent while
// every Gemini model still had room.
test("a family the quota summary leaves out is read off the per-model view, and the summary's own pools stand", async () => {
    const asked: string[] = [];
    const read = await fetchTranslatorUsage({
        fetchFn: proxiedGoogle({ retrieveUserQuotaSummary: { status: 200, body: SUMMARY_WITHOUT_GEMINI }, fetchAvailableModels: { status: 200, body: PER_MODEL } }, asked),
        managementUrl: "http://proxy",
        managementToken: "t",
        provider: "gemini",
        file: GOOGLE_FILE,
    });
    expect(asked).toEqual(["retrieveUserQuotaSummary", "fetchAvailableModels"]);
    expect("usage" in read ? windowsOf(read.usage) : read).toEqual([
        expect.objectContaining({ id: "3p:7d", utilization: 100, gates: { models: ["claude", "gpt"] } }),
        expect.objectContaining({ id: "gemini:7d", label: "Gemini models", utilization: 75, gates: { models: ["gemini"] } }),
    ]);
});

test("a summary naming both families still requires the account's model list", async () => {
    const both = {
        groups: [
            { displayName: "Gemini models", buckets: [{ bucketId: "gemini-weekly", remainingFraction: 0.5 }] },
            ...SUMMARY_WITHOUT_GEMINI.groups,
        ],
    };
    const asked: string[] = [];
    const full = await fetchTranslatorUsage({
        fetchFn: proxiedGoogle({ retrieveUserQuotaSummary: { status: 200, body: both }, fetchAvailableModels: { status: 200, body: PER_MODEL } }, asked),
        managementUrl: "http://proxy",
        managementToken: "t",
        provider: "gemini",
        file: GOOGLE_FILE,
    });
    expect(asked).toEqual(["retrieveUserQuotaSummary", "fetchAvailableModels"]);
    expect("usage" in full ? windowsOf(full.usage).map((window) => window.id) : full).toEqual(["gemini:7d", "3p:7d"]);

    const partial = await fetchTranslatorUsage({
        fetchFn: proxiedGoogle({ retrieveUserQuotaSummary: { status: 200, body: both } }, []),
        managementUrl: "http://proxy",
        managementToken: "t",
        provider: "gemini",
        file: GOOGLE_FILE,
    });
    expect(partial).toEqual({
        usage: expect.objectContaining({ groups: [expect.objectContaining({ id: "gemini", windows: [expect.objectContaining({ id: "gemini:7d" })] })] }),
    });
});

test("Google's disabled Claude rows rule out the full third-party week and session reported for the account", async () => {
    const read = await fetchTranslatorUsage({
        fetchFn: proxiedGoogle({
            retrieveUserQuotaSummary: { status: 200, body: { groups: [
                { displayName: "Gemini Models", buckets: [{ bucketId: "gemini-weekly", remainingFraction: 0 }] },
                { displayName: "Claude and GPT models", buckets: [
                    { bucketId: "3p-weekly", remainingFraction: 1 },
                    { bucketId: "3p-5h", remainingFraction: 1 },
                ] },
            ] } },
            fetchAvailableModels: { status: 200, body: { models: {
                "gemini-4-hydrogen-sonar": { quotaInfo: { remainingFraction: 0 } },
                "claude-sonnet-5-5-disabled": { disabled: true, tagTitle: "Paid Pro" },
                "claude-opus-5-5-disabled": { disabled: true, tagTitle: "Paid Pro", quotaInfo: { remainingFraction: 1 } },
            }, deprecatedModelIds: { "paper-volcano-eap": { newModelId: "gemini-3.1-flash-image" } } } },
        }, []),
        managementUrl: "http://proxy",
        managementToken: "t",
        provider: "gemini",
        file: GOOGLE_FILE,
    });
    expect(read).toEqual({
        usage: expect.objectContaining({
            groups: [expect.objectContaining({ id: "gemini", windows: [expect.objectContaining({ id: "gemini:7d", utilization: 100 })] })],
            unavailableModels: { models: ["claude", "gpt"] },
            retiredModels: ["paper-volcano-eap"],
        }),
    });
});

// A summary that answers nothing usable no longer leaves the account unread when the per-model view answers.
test("the per-model view alone is a reading when the summary refuses", async () => {
    const weekIso = futureIso(3 * 86_400);
    const read = await fetchTranslatorUsage({
        fetchFn: proxiedGoogle({
            fetchAvailableModels: {
                status: 200,
                body: {
                    models: {
                        "gemini-3.8-flash-tiered": { quotaInfo: { remainingFraction: 0.25, resetTime: weekIso } },
                        "claude-opus-4-6-thinking": { quotaInfo: { resetTime: weekIso } },
                    },
                },
            },
        }, []),
        managementUrl: "http://proxy",
        managementToken: "t",
        provider: "gemini",
        file: GOOGLE_FILE,
    });
    expect("usage" in read ? windowsOf(read.usage).map((window) => [window.id, window.utilization]) : read).toEqual([
        ["gemini:7d", 75],
        ["3p:7d", 100],
    ]);
});

// Every answer is shown to the answer watch under its endpoint, and Google's two figures for one pool are compared.
test("each answer reaches the watch, and Google's two sources disagreeing about a pool is said", async () => {
    const observed: string[] = [];
    const disagreements: { pool: string; readings: readonly number[] }[] = [];
    const watch = {
        observe: (endpoint: string) => void observed.push(endpoint),
        disagree: (_endpoint: string, pool: string, readings: readonly number[]) => void disagreements.push({ pool, readings }),
    };
    const roomyThirdParty = {
        models: {
            ...PER_MODEL.models,
            "claude-opus-4-6-thinking": { quotaInfo: { remainingFraction: 0.6, resetTime: futureIso(3 * 86_400) } },
        },
    };
    await fetchTranslatorUsage({
        fetchFn: proxiedGoogle({ retrieveUserQuotaSummary: { status: 200, body: SUMMARY_WITHOUT_GEMINI }, fetchAvailableModels: { status: 200, body: roomyThirdParty } }, []),
        managementUrl: "http://proxy",
        managementToken: "t",
        provider: "gemini",
        file: GOOGLE_FILE,
        watch,
    });
    expect(observed).toEqual(["gemini:retrieveUserQuotaSummary", "gemini:fetchAvailableModels"]);
    // The summary reads the Claude and GPT pool spent; the per-model view, 40% used.
    expect(disagreements).toEqual([{ pool: "Claude and GPT models", readings: [100, 40] }]);
});

test("a 5-hour Google summary bucket neither disagrees with nor suppresses the 7-day per-model view, and the summary wins where it names the window", async () => {
    const disagreements: { pool: string; readings: readonly number[] }[] = [];
    const watch = {
        observe: () => undefined,
        disagree: (_endpoint: string, pool: string, readings: readonly number[]) => void disagreements.push({ pool, readings }),
    };
    const bothBuckets = {
        groups: [
            {
                displayName: "Claude and GPT models",
                buckets: [
                    { bucketId: "3p-5h", displayName: "5-Hour Limit Remaining", remainingFraction: 0.5 },
                    { bucketId: "3p-weekly", displayName: "Weekly Limit Remaining", remainingFraction: 1 },
                ],
            },
        ],
    };
    const perModelFresh = {
        models: {
            "claude-opus-5-5-high": { quotaInfo: { remainingFraction: 1, resetTime: futureIso(7 * 86_400) } },
            "gemini-4-neon": { quotaInfo: { remainingFraction: 1, resetTime: futureIso(7 * 86_400) } },
        },
    };
    const withBoth = await fetchTranslatorUsage({
        fetchFn: proxiedGoogle({ retrieveUserQuotaSummary: { status: 200, body: bothBuckets }, fetchAvailableModels: { status: 200, body: perModelFresh } }, []),
        managementUrl: "http://proxy",
        managementToken: "t",
        provider: "gemini",
        file: GOOGLE_FILE,
        watch,
    });
    expect(disagreements).toEqual([]);
    expect("usage" in withBoth ? windowsOf(withBoth.usage).map((window) => [window.id, window.periodSeconds, window.within]) : withBoth).toEqual([
        ["3p:7d", 7 * 86_400, undefined],
        ["3p:5h", 5 * 3_600, "3p:7d"],
        ["gemini:7d", 7 * 86_400, undefined],
    ]);

    // When the summary reports only the 5-hour 3p bucket, the per-model 7-day 3p reading still fills in and nests the 5h window inside it.
    const fiveHourOnly = {
        groups: [{ displayName: "Claude and GPT models", buckets: [{ bucketId: "3p-5h", remainingFraction: 0.5 }] }],
    };
    const filled = await fetchTranslatorUsage({
        fetchFn: proxiedGoogle({ retrieveUserQuotaSummary: { status: 200, body: fiveHourOnly }, fetchAvailableModels: { status: 200, body: perModelFresh } }, []),
        managementUrl: "http://proxy",
        managementToken: "t",
        provider: "gemini",
        file: GOOGLE_FILE,
        watch,
    });
    expect(disagreements).toEqual([]);
    expect("usage" in filled ? windowsOf(filled.usage).map((window) => [window.id, window.within]) : filled).toEqual([
        ["3p:7d", undefined],
        ["3p:5h", "3p:7d"],
        ["gemini:7d", undefined],
    ]);

    // When the summary names a Gemini weekly window and the per-model reading is unresolved (59m out), the summary still wins.
    const summaryGemini = {
        groups: [{ displayName: "Gemini models", buckets: [{ bucketId: "gemini-weekly", remainingFraction: 0.25 }] }],
    };
    const touchedGeminiSoon = {
        models: { "gemini-4-neon": { quotaInfo: { remainingFraction: 0.6, resetTime: futureIso(59 * 60) } } },
    };
    const summaryWins = await fetchTranslatorUsage({
        fetchFn: proxiedGoogle({ retrieveUserQuotaSummary: { status: 200, body: summaryGemini }, fetchAvailableModels: { status: 200, body: touchedGeminiSoon } }, []),
        managementUrl: "http://proxy",
        managementToken: "t",
        provider: "gemini",
        file: GOOGLE_FILE,
        watch,
    });
    expect("usage" in summaryWins ? windowsOf(summaryWins.usage).map((window) => [window.id, window.utilization]) : summaryWins).toEqual([
        ["gemini:7d", 75],
    ]);
});

// The translator's own xAI sign-in, read where xAI's CLI reads its own.
test("a routed Grok account is read from xAI's billing endpoint with the credential's token", async () => {
    const calls: unknown[] = [];
    const fetchFn: typeof fetch = Object.assign(
        async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
            calls.push(JSON.parse(String(init?.body)));
            const body = JSON.stringify({ config: { creditUsagePercent: 58, currentPeriod: { type: "USAGE_PERIOD_TYPE_MONTHLY", start: "2026-12-01T00:00:00Z", end: "2027-01-01T00:00:00Z" } } });
            return Response.json({ status_code: 200, body });
        },
        { preconnect: () => undefined },
    );
    const read = await fetchTranslatorUsage({ fetchFn, managementUrl: "http://proxy", managementToken: "t", provider: "grok", file: { name: "xai-1.json", auth_index: "7" } });
    expect("usage" in read ? windowsOf(read.usage) : read).toMatchObject([{ id: "plan:1mo", utilization: 58 }]);
    expect(calls).toEqual([
        {
            auth_index: "7",
            method: "GET",
            url: "https://cli-chat-proxy.grok.com/v1/billing?format=credits",
            header: { Authorization: "Bearer $TOKEN$", "X-XAI-Token-Auth": "xai-grok-cli", Accept: "application/json" },
        },
    ]);
});
