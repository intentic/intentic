import { pino } from "pino";
import { type ClaudeStore, displayLabel, type StoredAccount } from "./claude-credentials.js";
import { RATE_LIMIT_PARK_MS } from "../../../usage/calls/direct-call.js";
import { claudeHeadroomSource, claudeUsageGroups, readClaudeUsage } from "./claude-usage.js";
import { legacyUsage, legacyWindowId, serviceState, windowsOf } from "@intentic/sandbox-contract/models/plan-pools";
import { claudeLimitRefusal, claudeReading } from "./claude-usage.testing.js";

// Anthropic OAuth usage payload, pinned (a private endpoint, not a published contract): defends the mapping from every
// pool to its allowance group and named window, and that an unrecognised shape costs one window, not the read.

const silent = pino({ level: "silent" });

// One live account's answer, whole: a team plan mid-session, 5-hour spent, weekly pools barely touched, and a per-model
// weekly slice the flat keys can't read at all.
const LIVE_PAYLOAD = {
    five_hour: { utilization: 100, resets_at: "2026-08-02T17:30:00.254038+00:00", limit_dollars: null, used_dollars: null },
    seven_day: { utilization: 10, resets_at: "2026-08-09T03:00:00.254106+00:00", limit_dollars: null, used_dollars: null },
    seven_day_oauth_apps: null,
    seven_day_opus: null,
    seven_day_sonnet: null,
    seven_day_cowork: null,
    tangelo: null,
    nimbus_quill: null,
    extra_usage: { is_enabled: false, utilization: null, user_disabled: true },
    limits: [
        { kind: "session", group: "session", percent: 100, severity: "critical", resets_at: "2026-08-02T17:30:00.254038+00:00", scope: null },
        { kind: "weekly_all", group: "weekly", percent: 10, severity: "normal", resets_at: "2026-08-09T03:00:00.254106+00:00", scope: null },
        {
            kind: "weekly_scoped",
            group: "weekly",
            percent: 82,
            severity: "warning",
            resets_at: "2026-08-09T03:00:00.254423+00:00",
            scope: { model: { id: null, display_name: "Fable" }, surface: null },
        },
    ],
    spend: { used: { amount_minor: 0, currency: "USD" }, percent: 0, enabled: false },
    member_dashboard_available: false,
};

test("reads every pool the limits list names, including the per-model slice the flat keys cannot report", () => {
    // Resets land in whole seconds (the SDK's rate_limit-frame unit), converted from ISO-8601 with sub-second precision
    // and an offset, ordered longest first with nested windows pointing within the plan's week.
    expect(claudeUsageGroups(LIVE_PAYLOAD)).toEqual([
        {
            id: "plan",
            gates: "all",
            windows: [
                { id: "plan:7d", utilization: 10, resetsAt: 1_786_244_400, periodSeconds: 604_800, gates: "all", rounded: true },
                // Gated to the tier the plan named it by, so it binds a Fable turn and leaves a Haiku call alone. Whole percents, so
                // the 100 below is at the line, not proven spent. A week long, as its key says, though its name says only "Fable".
                { id: "plan:7d:fable", label: "Fable", utilization: 82, resetsAt: 1_786_244_400, periodSeconds: 604_800, gates: { models: ["Fable"] }, within: "plan:7d", rounded: true },
                { id: "plan:5h", utilization: 100, resetsAt: 1_785_691_800, periodSeconds: 18_000, gates: "all", within: "plan:7d", rounded: true },
            ],
        },
    ]);
});

test("names a surface-scoped pool as its own group, and an unrecognised one inside plan by its own kind", () => {
    expect(
        claudeUsageGroups({
            limits: [
                { kind: "weekly_scoped", percent: 40, resets_at: null, scope: { surface: { display_name: "Cowork" } } },
                {
                    kind: "weekly_scoped",
                    percent: 5,
                    resets_at: null,
                    scope: { model: { display_name: "Opus" }, surface: { display_name: "Cowork" } },
                },
                // An unrecognised pool still draws, under its own id in `plan`, never folded into a neighbour's meter.
                { kind: "monthly_all", percent: 12, resets_at: null, scope: null },
                // No percentage is no reading: skipped, not reported as an empty pool.
                { kind: "weekly_all", percent: null, resets_at: null, scope: null },
            ],
        }),
    ).toEqual([
        // A surface alone is another product's allowance on this plan: shown in its own group, never binding a turn here.
        {
            id: "surface:cowork",
            label: "Cowork",
            gates: "none",
            windows: [{ id: "surface:cowork:7d", label: "Cowork", utilization: 40, periodSeconds: 604_800, gates: "none", rounded: true }],
        },
        {
            id: "plan",
            gates: "all",
            windows: [
                // Unscoped, so the plan's own, and it gates everything; the Opus weekly slice nests inside the monthly window.
                { id: "plan:monthly-all", utilization: 12, periodSeconds: 2_592_000, gates: "all", rounded: true },
                { id: "plan:7d:opus", label: "Opus · Cowork", utilization: 5, periodSeconds: 604_800, gates: { models: ["Opus"] }, within: "plan:monthly-all", rounded: true },
            ],
        },
    ]);
});

test("falls back to the flat pool keys when the payload carries no list", () => {
    // Every key with a real reading counts, even an unfamiliar one; a null pool is dropped, not drawn at 0%.
    expect(
        claudeUsageGroups({
            five_hour: { utilization: 12.4, resets_at: "2026-07-27T18:00:00.000Z" },
            seven_day: { utilization: 98, resets_at: "2026-07-29T09:00:00.000Z" },
            seven_day_cowork: { utilization: 3, resets_at: null },
            seven_day_opus: { utilization: 44, resets_at: null },
            seven_day_sonnet: { utilization: null, resets_at: null },
            limits: [],
        }),
    ).toEqual([
        {
            id: "plan",
            gates: "all",
            windows: [
                { id: "plan:7d", utilization: 98, resetsAt: Date.parse("2026-07-29T09:00:00.000Z") / 1000, periodSeconds: 604_800, gates: "all", rounded: true },
                { id: "plan:7d:opus", utilization: 44, periodSeconds: 604_800, gates: { models: ["opus"] }, within: "plan:7d", rounded: true },
                { id: "plan:5h", utilization: 12.4, resetsAt: Date.parse("2026-07-27T18:00:00.000Z") / 1000, periodSeconds: 18_000, gates: "all", within: "plan:7d", rounded: true },
            ],
        },
        // A flat key this sandbox's turns don't spend: shown in its own non-binding group.
        {
            id: "seven_day_cowork",
            gates: "none",
            windows: [{ id: "seven_day_cowork", utilization: 3, periodSeconds: 604_800, gates: "none", rounded: true }],
        },
    ]);
});

// 2026-11-19: the length is stated where the endpoint's own key names it (or 7d for Claude's slices), once, so the rule
// never has to read it off a name: a model's weekly slice is named only by its model ("Fable").
test("states each pool's length by the period its key or group names, 7d for slices, and none where neither names one", () => {
    expect(
        windowsOf({
            groups: claudeUsageGroups({
                limits: [
                    { kind: "five_hour", percent: 3, resets_at: null, scope: null },
                    { kind: "tangelo_scoped", group: "weekly", percent: 4, resets_at: null, scope: { model: { display_name: "Haiku" } } },
                    { kind: "tangelo_slice", percent: 7, resets_at: null, scope: { model: { display_name: "Sonnet" } } },
                    { kind: "tangelo_surface", percent: 8, resets_at: null, scope: { surface: { display_name: "Web" } } },
                    { kind: "tangelo", percent: 5, resets_at: null, scope: null },
                ],
            }),
        }).map((window) => [window.id, window.periodSeconds]),
    ).toEqual([
        ["plan:7d:haiku", 604_800],
        ["plan:7d:sonnet", 604_800],
        ["plan:five-hour", 18_000],
        ["plan:tangelo", undefined],
        ["surface:web:7d", 604_800],
    ]);
    expect(
        windowsOf({ groups: claudeUsageGroups({ seven_day_oauth_apps: { utilization: 1 }, tangelo: { utilization: 2 } }) }).map((window) => [
            window.id,
            window.periodSeconds,
        ]),
    ).toEqual([
        ["seven_day_oauth_apps", 604_800],
        ["tangelo", undefined],
    ]);
});

test("window ids equal what legacyWindowId and legacyUsage give the old Claude pool kinds", () => {
    const limitsIds = windowsOf({
        groups: claudeUsageGroups({
            limits: [
                { kind: "session", percent: 10 },
                { kind: "weekly_all", percent: 20 },
                { kind: "weekly_scoped", percent: 30, scope: { model: { display_name: "Fable" } } },
                { kind: "weekly_scoped", percent: 40, scope: { surface: { display_name: "Cowork" } } },
                { kind: "monthly_all", percent: 50 },
                { kind: "five_hour", percent: 60 },
                { kind: "tangelo", percent: 70 },
            ],
        }),
    }).map((window) => window.id);
    expect(new Set(limitsIds)).toEqual(
        new Set([
            legacyWindowId("five_hour"),
            legacyWindowId("seven_day"),
            legacyWindowId("model:Fable", "Fable"),
            legacyWindowId("surface:Cowork", "Cowork"),
            legacyWindowId("claude:monthly_all"),
            legacyWindowId("claude:five_hour"),
            legacyWindowId("claude:tangelo"),
        ]),
    );

    const flatPayload = {
        five_hour: { utilization: 10 },
        seven_day: { utilization: 20 },
        seven_day_opus: { utilization: 30 },
        seven_day_sonnet: { utilization: 40 },
        seven_day_cowork: { utilization: 50 },
        tangelo: { utilization: 60 },
    };
    const flatGroups = claudeUsageGroups(flatPayload);
    const convertedFlat = legacyUsage({
        measuredAt: 0,
        windows: [
            { kind: "five_hour", utilization: 10, gates: "all", periodSeconds: 18_000, rounded: true },
            { kind: "seven_day", utilization: 20, gates: "all", periodSeconds: 604_800, rounded: true },
            { kind: "seven_day_opus", utilization: 30, gates: { models: ["opus"] }, periodSeconds: 604_800, rounded: true },
            { kind: "seven_day_sonnet", utilization: 40, gates: { models: ["sonnet"] }, periodSeconds: 604_800, rounded: true },
            { kind: "seven_day_cowork", utilization: 50, gates: "none", periodSeconds: 604_800, rounded: true },
            { kind: "tangelo", utilization: 60, gates: "none", rounded: true },
        ],
    });
    expect(flatGroups).toEqual(convertedFlat.groups);
    expect(windowsOf({ groups: flatGroups.slice(0, 1) }).map((window) => window.id)).toEqual(
        [legacyWindowId("seven_day"), legacyWindowId("seven_day_opus"), legacyWindowId("seven_day_sonnet"), legacyWindowId("five_hour")],
    );
});

test("never counts purchased credits as a plan pool", () => {
    // extra_usage is credits bought beyond the plan; treating it as a pool would let spent credits skew headroom.
    expect(claudeUsageGroups({ extra_usage: { is_enabled: true, utilization: 96 }, five_hour: { utilization: 4, resets_at: null } })).toEqual([
        { id: "plan", gates: "all", windows: [{ id: "plan:5h", utilization: 4, periodSeconds: 18_000, gates: "all", rounded: true }] },
    ]);
});

test("an unreadable payload is no reading at all", () => {
    expect(claudeUsageGroups(undefined)).toEqual([]);
    expect(claudeUsageGroups({ limits: "soon" })).toEqual([]);
});

test("a 429 always carries a stay-away: the endpoint's own, or the park when it names none", async () => {
    const limited = (async () => ({ ok: false, status: 429, headers: new Headers({ "retry-after": "30" }) })) as unknown as typeof fetch;
    expect(await readClaudeUsage("tok", limited)).toEqual({ groups: [], retryAfterMs: 30_000 });

    // This endpoint does send `retry-after: 0`, and reading that as "retry at once" is what kept its budget spent:
    // every trigger asked again, so the account it was rate-limiting never got a reading back.
    for (const headers of [new Headers(), new Headers({ "retry-after": "0" }), new Headers({ "retry-after": "soon" })]) {
        const bare = (async () => ({ ok: false, status: 429, headers })) as unknown as typeof fetch;
        expect(await readClaudeUsage("tok", bare)).toEqual({ groups: [], retryAfterMs: RATE_LIMIT_PARK_MS });
    }
});

// Claude half of the headroom service: one target per connected account that can still read, on its own token. Pinned
// here is which accounts become targets and what a read answers; when they're asked is headroom.ts's own suite.

const account = (id: string, over: Partial<StoredAccount> = {}): StoredAccount => ({
    id,
    label: id,
    connectedAt: 0,
    accessToken: `tok-${id}`,
    ...over,
});

const memoryStore = (accounts: readonly StoredAccount[]): ClaudeStore => ({
    logger: silent,
    read: async (id) => accounts.find((entry) => entry.id === id),
    write: async () => {},
    clear: async () => {},
    list: async () =>
        accounts.map((entry) => ({
            id: entry.id,
            label: displayLabel(entry),
            connectedAt: entry.connectedAt,
            // Store's own rule (toAccount): a revoked credential lists as needing reconnect.
            ...(entry.revokedAt === undefined ? {} : { needsReauth: true }),
        })),
    withRefreshLock: (_id, act) => act(),
});

const endpoint = (body: unknown, ok = true): typeof fetch =>
    (() => Promise.resolve(Response.json(body, { status: ok ? 200 : 403 }))) as unknown as typeof fetch;

test("publishes one target per account that can read, keyed by the account, and skips a revoked credential", async () => {
    const source = claudeHeadroomSource(memoryStore([account("a"), account("revoked", { revokedAt: 1 }), account("b")]), endpoint(LIVE_PAYLOAD));
    const targets = await source.targets();
    expect(targets.map((target) => [target.provider, target.key])).toEqual([
        ["claude", "a"],
        ["claude", "b"],
    ]);
    expect(await targets[0]!.read()).toEqual({ groups: claudeUsageGroups(LIVE_PAYLOAD) });
    // Every target carries this endpoint's read budget, so a background trigger cannot ask per turn or per screen.
    expect(targets.map((target) => target.minAgeMs)).toEqual([300_000, 300_000]);
});

test("a refused read answers no groups, never an empty measurement, and says why", async () => {
    // Empty groups means "could not read", never "no limits": the service keeps the last good snapshot standing, and
    // marks it with these words so no screen dates a fresh fleet by it.
    const refused = claudeHeadroomSource(
        memoryStore([account("a")]),
        endpoint({ type: "error", error: { type: "permission_error", message: "OAuth token does not meet scope requirement" } }, false),
    );
    const [target] = await refused.targets();
    expect(await target!.read()).toEqual({ groups: [], failure: "OAuth token does not meet scope requirement" });

    // Nothing to lift from the body: the status stands in, never silence.
    const [bare] = await claudeHeadroomSource(memoryStore([account("a")]), endpoint({}, false)).targets();
    expect(await bare!.read()).toEqual({ groups: [], failure: "HTTP 403" });
});

// 2026-10-28: the read refused Claude account d8561075… in these words at 06:58, two hours before a turn on it was refused
// for its seat. Not proof (at 10-27 19:54 the same words came, and turns served from 21:17): only the seat check's probe is.
test("a read refused in the organisation's words hands the account to the seat check, and no other refusal does", async () => {
    const hinted: string[] = [];
    const hint = (id: string): void => void hinted.push(id);
    const said = "OAuth authentication is currently not allowed for this organization.";
    const [org] = await claudeHeadroomSource(memoryStore([account("a")]), endpoint({ type: "error", error: { message: said } }, false), undefined, undefined, hint).targets();
    expect(await org!.read()).toEqual({ groups: [], failure: said });

    const seat = endpoint({ type: "error", error: { message: "Your organization has disabled Claude subscription access for Claude Code." } }, false);
    const [seatless] = await claudeHeadroomSource(memoryStore([account("b")]), seat, undefined, undefined, hint).targets();
    await seatless!.read();

    const scope = endpoint({ type: "error", error: { message: "OAuth token does not meet scope requirement" } }, false);
    const [other] = await claudeHeadroomSource(memoryStore([account("c")]), scope, undefined, undefined, hint).targets();
    await other!.read();
    expect(hinted).toEqual(["a", "b"]);
});

// What claude-usage.testing.ts promises every test that builds a Claude account with it: the reading comes out as this
// reader files one, every pool rounded, so a full pool reads at the line and only a refusal on file proves it spent.
test("a test's Claude reading is filed as the reader files one: at the line until a refusal proves it spent", () => {
    const reading = claudeReading({ five_hour: { utilization: 100, resetsAt: 2_000_000_000 } }, 1_000);
    expect(reading.groups).toEqual([
        { id: "plan", gates: "all", windows: [{ id: "plan:5h", utilization: 100, resetsAt: 2_000_000_000, periodSeconds: 18_000, gates: "all", rounded: true }] },
    ]);
    expect(serviceState({ account: "a", usage: reading }, [], undefined, 1_000)).toEqual({ kind: "ready", room: 0, renewsAt: 2_000_000_000 });
    const refused = claudeLimitRefusal({ account: "a", resetsAt: 2_000_000_000, at: 500 });
    expect(serviceState({ account: "a", usage: reading }, [refused], undefined, 1_000)).toEqual({ kind: "spent", reopensAt: 2_000_000_000 });
});
