import type { AllowanceGroup, ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { unstubbed } from "@intentic/testing";
import type { ClaudeStore } from "../../agent/providers/claude/claude-credentials.js";
import { type ClaimDeps, claimAndSettle, readLimitReset } from "./claude-limit-reset.js";
import { claudeUsageGroups } from "../../agent/providers/claude/claude-usage.js";
import { RATE_LIMIT_PARK_MS } from "../../usage/calls/direct-call.js";

// Once-a-week session-limit reset, over its two seams: the stored credential and the provider (stubbed as fetch).
// Shapes are transcribed from live responses, not invented.

// Enough of the store for `ensureFreshToken`: a stored account whose token has no expiry is usable as it stands.
const storing = (read: ClaudeStore["read"]): ClaudeStore => unstubbed<ClaudeStore>("claudeStore", { read });
const CONNECTED = storing(async () => ({ id: "a", connectedAt: 1, accessToken: "tok" }));
const GONE = storing(async () => undefined);
const UNREADABLE = storing(async () => {
    throw new Error("EIO: i/o error, open 'claude-accounts.json'");
});

// What the claim and the probe reach: the headroom service's park and readings for this endpoint, and the refusal ledger.
const world = ({ store = CONNECTED, parked = false, refusals = [] }: { store?: ClaudeStore; parked?: boolean; refusals?: readonly ProviderRefusal[] } = {}) => {
    const parks: unknown[] = [];
    const filed: { account: string; groups: readonly AllowanceGroup[] }[] = [];
    let standing = [...refusals];
    const deps: ClaimDeps = {
        store,
        headroom: {
            parked: async () => parked,
            park: async (...asked) => {
                parks.push(asked);
            },
            record: async (_provider, account, usage) => {
                filed.push({ account, groups: usage.groups });
            },
        },
        refusals: {
            drop: async (from, which) => {
                const before = standing.length;
                standing = standing.filter((refusal) => from !== "claude" || !which(refusal));
                return standing.length < before;
            },
        },
    };
    return { deps, parks, filed, standing: () => standing };
};

// A fetch that answers each URL from a table and records what it was asked.
const provider = (answers: Record<string, { status?: number; body?: unknown }>) => {
    const calls: { url: string; userAgent: string | null; body: unknown }[] = [];
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, userAgent: new Headers(init?.headers).get("User-Agent"), body: init?.body });
        const answer = Object.entries(answers).find(([key]) => url.includes(key))?.[1] ?? { status: 404 };
        return Response.json(answer.body ?? {}, { status: answer.status ?? 200 });
    }) as unknown as typeof fetch;
    return { fetchFn, calls };
};
const USAGE = "/api/oauth/usage";
const probing = (answer: { status?: number; body?: unknown }) => provider({ [USAGE]: answer });

const seconds = (iso: string): number => Date.parse(iso) / 1000;
const ELIGIBLE = { eligible: true, available: true, in_experiment: true, arm: "reset", ineligible_reason: null, weekly_resets_at: "2026-09-08T00:00:00Z" };
const SPENT_WINDOW = { five_hour: { utilization: 100, resets_at: "2026-09-08T00:00:00Z" }, seven_day: { utilization: 4 } };

test("an eligible account is offered, the probe asking as the CLI at the wall, and the usage it paid for is filed", async () => {
    const { fetchFn, calls } = probing({ body: { juniper_tide: ELIGIBLE, ...SPENT_WINDOW } });
    const { deps, filed } = world();
    expect(await readLimitReset(deps, "a", fetchFn)).toEqual({ available: true, weeklyResetsAt: seconds("2026-09-08T00:00:00Z") });
    // Without the CLI User-Agent header, the provider answers ineligible_reason "surface" for every account.
    expect(calls[0]?.userAgent).toMatch(/^claude-cli\//);
    expect(calls[0]?.url).toContain("at_wall=1");
    // For an account at the wall this is the freshest reading anything will get.
    expect(filed).toEqual([{ account: "a", groups: claudeUsageGroups(SPENT_WINDOW) }]);
});

test.each<[string, { status?: number; body?: unknown }, object | undefined]>([
    // Live affected-account response: generally eligible, but claiming answered ineligible.
    ["an account outside the reset rollout", { body: { juniper_tide: { ...ELIGIBLE, arm: null, weekly_resets_at: null } } }, { available: false }],
    ["the rollout's control arm", { body: { juniper_tide: { ...ELIGIBLE, arm: "control", weekly_resets_at: null } } }, { available: false }],
    // An organisation-managed plan is outside the programme entirely, told so with a null block.
    ["an organisation-managed plan", { body: { juniper_tide: null } }, { available: false }],
    [
        "a grant already spent this week",
        { body: { juniper_tide: { eligible: true, available: false, ineligible_reason: "already_used", next_available_at: "2026-09-08T00:00:00Z" } } },
        { available: false, reason: "already_used", nextAvailableAt: seconds("2026-09-08T00:00:00Z") },
    ],
    // No answer about eligibility: cached as a no, it hid an eligible account's reset, so it stays unanswered.
    ["a busy endpoint", { status: 429 }, undefined],
    ["a failing endpoint", { status: 503 }, undefined],
    ["an answer that names no programme", { body: {} }, undefined],
    ["an answer that is no payload", { body: null }, undefined],
    ["a malformed programme", { body: { juniper_tide: {} } }, undefined],
])("%s draws no button from a guess", async (_what, answer, status) => {
    expect<unknown>(await readLimitReset(world().deps, "a", probing(answer).fetchFn)).toEqual(status);
});

test("a gone credential is a known no, an unreadable one no answer, and neither asks the provider", async () => {
    const { fetchFn, calls } = probing({ body: { juniper_tide: ELIGIBLE } });
    expect(await readLimitReset(world({ store: GONE }).deps, "a", fetchFn)).toEqual({ available: false });
    expect(await readLimitReset(world({ store: UNREADABLE }).deps, "a", fetchFn)).toBeUndefined();
    expect(calls).toEqual([]);
});

// The headroom sweep reads the same URL. Two readers of one budgeted endpoint have to share one stay-away, or the budget
// the number on screen depends on is spent by the caller that is not being bounded.
test("a probe never lands on an endpoint the provider is already holding off, and arms that hold from its own 429", async () => {
    const held = probing({ body: { juniper_tide: ELIGIBLE } });
    expect(await readLimitReset(world({ parked: true }).deps, "a", held.fetchFn)).toBeUndefined();
    expect(held.calls).toEqual([]);

    const { deps, parks } = world();
    await readLimitReset(deps, "a", probing({ status: 429 }).fetchFn);
    // No retry-after on this answer, so the endpoint's own park stands in.
    expect(parks).toEqual([["claude", "a", RATE_LIMIT_PARK_MS]]);
});

const claiming = (answer: { status?: number; body?: unknown }, profile: unknown = { organization: { uuid: "org-1", name: "Personal" } }) =>
    provider({ "/api/oauth/profile": { body: profile }, "/reset_rate_limits": answer, [USAGE]: { body: { five_hour: { utilization: 0 }, seven_day: { utilization: 40 } } } });

test.each<[string, { status?: number; body?: unknown }, object]>([
    ["a reset, with the next grant", { body: { result: "reset", next_available_at: "2026-09-12T00:00:00Z" } }, { result: "reset", nextAvailableAt: seconds("2026-09-12T00:00:00Z") }],
    ["a grant already used", { body: { result: "already_used" } }, { result: "already_used" }],
    ["an ineligible account", { body: { result: "ineligible" } }, { result: "ineligible" }],
    // The reading that neither claims a reset nor blames the account.
    ["a word nobody knows", { body: { result: "quantum" } }, { result: "unavailable" }],
    // The endpoint asking for a moment, not the grant being gone, so it stays retryable.
    ["a busy endpoint", { status: 429 }, { result: "unavailable", detail: expect.any(String) as string }],
    ["a failing endpoint", { status: 500 }, { result: "error", detail: expect.any(String) as string }],
])("a claim hands back the provider's own word: %s", async (_what, answer, claim) => {
    const { fetchFn, calls } = claiming(answer);
    expect<unknown>(await claimAndSettle(world().deps, "a", fetchFn)).toEqual(claim);
    expect(calls.find((call) => call.url.includes("reset_rate_limits"))).toMatchObject({
        url: expect.stringContaining("/api/organizations/org-1/reset_rate_limits") as string,
        body: JSON.stringify({ program: "juniper_tide" }),
    });
});

test("a claim with no credential or no organisation to address errors rather than posting nowhere", async () => {
    const { fetchFn, calls } = claiming({ body: { result: "reset" } }, {});
    expect(await claimAndSettle(world().deps, "a", fetchFn)).toMatchObject({ result: "error" });
    expect(await claimAndSettle(world({ store: UNREADABLE }).deps, "a", fetchFn)).toMatchObject({ result: "error" });
    expect(calls.map((call) => call.url)).toEqual([expect.stringContaining("/api/oauth/profile")]);
});

// THE FAILURE THIS PREVENTS: a reset claimed through the strip left the refusal on file standing, so the account read
// spent until its old reopen and every Continue was moved to another account (2026-11-12).
test("a window the provider says is open takes back the account's session refusals and files a fresh reading; any other word takes nothing", async () => {
    const at = Date.now() - 60_000;
    const inHours = (hours: number): number => Math.floor(Date.now() / 1000) + hours * 3600;
    const session: ProviderRefusal = { at, kind: "limit", message: "You've hit your session limit", account: "a", resetsAt: inHours(1) };
    const unnamed: ProviderRefusal = { at, kind: "limit", message: "usage limit reached", account: "a" };
    const kept: readonly ProviderRefusal[] = [
        { at, kind: "limit", message: "You've hit your weekly limit", account: "a", resetsAt: inHours(72) },
        { ...session, account: "b" },
        { at, kind: "entitlement", message: "Your organization has disabled Claude Code.", account: "a" },
    ];
    for (const result of ["reset", "not_limited"] as const) {
        const open = world({ refusals: [session, unnamed, ...kept] });
        expect(await claimAndSettle(open.deps, "a", claiming({ body: { result } }).fetchFn)).toEqual({ result });
        expect(open.standing()).toEqual([...kept]);
        expect(open.filed).toEqual([{ account: "a", groups: claudeUsageGroups({ five_hour: { utilization: 0 }, seven_day: { utilization: 40 } }) }]);
    }
    for (const result of ["already_used", "ineligible", "unavailable"]) {
        const shut = world({ refusals: [session] });
        await claimAndSettle(shut.deps, "a", claiming({ body: { result } }).fetchFn);
        expect(shut.standing()).toEqual([session]);
        expect(shut.filed).toEqual([]);
    }
});
