import type { AccountUsage, ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { PROMPT_CACHE_1H_MS, PROMPT_CACHE_5M_MS } from "../../run/turn/prompt-cache.js";
import { claudeReading } from "../claude/claude-usage.testing.js";
import { cacheCold, type ColdTurn, NEAR_SPENT, offSpentAccount, placeCold, RENEW_GAP_HOURS, REPLACE_GAP } from "./account-placement.js";
import type { PlaceDeps } from "./placement.js";

// Where a conversation runs once its cache has gone cold: kept where it is unless another account has clearly more room
// and nobody pinned this one. Moving off an account that cannot serve is blocked-account.test.ts's.

// A Claude account's five-hour pool, as the reader files it (rounded).
const reading = (utilization: number): AccountUsage => claudeReading({ five_hour: { utilization } });

const deps = (usage: Record<string, AccountUsage>): PlaceDeps => ({
    claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list: async () => [...TWO] }),
    claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => ({}) }),
    accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => usage }),
    providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({}) }),
    providerAccounts: async () => [],
    cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {}),
});

// SAFETY: the rule reads only an account's id and label; the rest of a stored row is the store's own business.
const TWO = [
    { id: "home", label: "home" },
    { id: "spare", label: "spare" },
] as OauthAccount[];

const cold: ColdTurn = { provider: "claude", harness: "native", named: undefined, remembered: "home", pinned: false, cold: true, model: undefined };

test("a cold, unpinned conversation moves to an account with at least the gap more room, saying both rooms", async () => {
    expect(await placeCold(deps({ home: reading(70), spare: reading(70 - REPLACE_GAP) }), cold)).toEqual({
        kind: "move",
        from: "home",
        to: "spare",
        labels: { from: "home", to: "spare" },
        reason: `"home" had 30% left and "spare" 50% left; the cache had gone cold, so moving cost nothing`,
        cold: true,
    });
});

test("a small difference in room is not worth a move", async () => {
    expect(await placeCold(deps({ home: reading(50), spare: reading(50 - REPLACE_GAP + 1) }), cold)).toEqual({ kind: "keep" });
});

test("an account nearly out moves for any gain", async () => {
    const nearlyOut = 100 - NEAR_SPENT;
    expect(await placeCold(deps({ home: reading(nearlyOut), spare: reading(nearlyOut - 5) }), cold)).toMatchObject({ kind: "move", to: "spare" });
});

// 2026-11-17: on Claude's Ultra plan, which meters only weekly pools, conversations sat on the account with the most room,
// renewing six days out, while another account's 40% reset unspent ten hours later.
describe("a cold conversation and when the allowances renew", () => {
    // The reading is judged on the real clock, so its resets are set from it.
    const NOW = Date.now();
    const S = Math.floor(NOW / 1000);
    const weekly = (utilization: number, renewsInHours: number): AccountUsage => claudeReading({ seven_day: { utilization, resetsAt: S + renewsInHours * 3_600 } }, NOW);

    test("moves onto an account renewing clearly sooner, even with less room, and says when each renews", async () => {
        expect(await placeCold(deps({ home: weekly(30, 144), spare: weekly(60, 10) }), cold, NOW)).toMatchObject({
            kind: "move",
            to: "spare",
            reason: `"spare" had 40% left, renewing in 10 hours, and "home" renewing in 6 days; the cache had gone cold, so moving cost nothing`,
        });
    });

    test("never moves toward an account renewing later, however much more room it has", async () => {
        expect(await placeCold(deps({ home: weekly(70, 10), spare: weekly(0, 144) }), cold, NOW)).toEqual({ kind: "keep" });
    });

    test("weighs room only between accounts renewing within the gap of each other, and never onto one nearly out", async () => {
        expect(await placeCold(deps({ home: weekly(70, 30), spare: weekly(70 - REPLACE_GAP, 30 + RENEW_GAP_HOURS - 1) }), cold, NOW)).toMatchObject({ kind: "move", to: "spare" });
        expect(await placeCold(deps({ home: weekly(30, 144), spare: weekly(100 - NEAR_SPENT, 10) }), cold, NOW)).toEqual({ kind: "keep" });
    });
});

// 2026-12-30: the account with a five-hour window is the one to spend while that window has plenty left; the one metered
// by the week alone keeps.
describe("a cold conversation between an account with a five-hour window and one metered by the week alone", () => {
    const NOW = Date.now();
    const S = Math.floor(NOW / 1000);
    const week = (utilization: number, renewsInHours: number) => ({ utilization, resetsAt: S + renewsInHours * 3_600 });
    const weekAlone = (used: number, renewsInHours: number): AccountUsage => claudeReading({ seven_day: week(used, renewsInHours) }, NOW);
    const withFiveHours = (used: number): AccountUsage => claudeReading({ five_hour: week(used, 2), seven_day: week(30, 124) }, NOW);

    test("moves onto the five-hour one, though its week resets later, only while that window has plenty left", async () => {
        expect(await placeCold(deps({ home: weekAlone(73, 113), spare: withFiveHours(35) }), cold, NOW)).toMatchObject({
            kind: "move",
            to: "spare",
            reason: `"spare" had 65% left and refills within the day, and "home" does not; the cache had gone cold, so moving cost nothing`,
        });
        expect(await placeCold(deps({ home: weekAlone(73, 113), spare: withFiveHours(60) }), cold, NOW)).toEqual({ kind: "keep" });
    });

    test("leaves the five-hour one only once it is nearly out, or for a week about to reset unspent", async () => {
        expect(await placeCold(deps({ home: withFiveHours(60), spare: weekAlone(20, 90) }), cold, NOW)).toEqual({ kind: "keep" });
        expect(await placeCold(deps({ home: withFiveHours(95), spare: weekAlone(73, 113) }), cold, NOW)).toMatchObject({ kind: "move", to: "spare" });
        expect(await placeCold(deps({ home: withFiveHours(35), spare: weekAlone(60, 10) }), cold, NOW)).toMatchObject({ kind: "move", to: "spare" });
    });
});

test("a warm cache, a pinned account, a named one and none on file all stay where routing points", async () => {
    const roomier = deps({ home: reading(90), spare: reading(10) });
    expect(await placeCold(roomier, { ...cold, cold: false })).toEqual({ kind: "keep" });
    expect(await placeCold(roomier, { ...cold, pinned: true })).toEqual({ kind: "keep" });
    expect(await placeCold(roomier, { ...cold, named: "home" })).toEqual({ kind: "keep" });
    expect(await placeCold(roomier, { ...cold, remembered: undefined })).toEqual({ kind: "keep" });
});

// Unmeasured is usable but never read as room: neither a reason to leave nor a place to go.
test("an unmeasured account neither moves nor is moved onto", async () => {
    expect(await placeCold(deps({ spare: reading(10) }), cold)).toEqual({ kind: "keep" });
    expect(await placeCold(deps({ home: reading(95) }), cold)).toEqual({ kind: "keep" });
});

describe("whether the cache is cold", () => {
    const now = 10 * PROMPT_CACHE_1H_MS;

    test("a known lifetime decides it", () => {
        expect(cacheCold({ at: now - PROMPT_CACHE_5M_MS + 1, ttlMs: PROMPT_CACHE_5M_MS }, now, now)).toBe(false);
        expect(cacheCold({ at: now - PROMPT_CACHE_5M_MS, ttlMs: PROMPT_CACHE_5M_MS }, now, now)).toBe(true);
    });

    test("with none known, quiet for the longest lifetime any provider offers is cold, and so is no record at all", () => {
        expect(cacheCold(undefined, now - PROMPT_CACHE_1H_MS + 1, now)).toBe(false);
        expect(cacheCold(undefined, now - PROMPT_CACHE_1H_MS, now)).toBe(true);
        expect(cacheCold(undefined, undefined, now)).toBe(true);
    });
});

// Off a spent allowance before the turn is sent to be refused, pinned or not: the 2026-10-29 Devin chat, refused twice on
// a spent account with two accounts beside it that nothing had refused.
describe("a conversation remembering an account the records call spent", () => {
    // SAFETY: the rule reads only an account's id and label, as TWO above.
    const DEVIN = [
        { id: "spent", label: "radarsu@gmail.com" },
        { id: "second", label: "second" },
        { id: "third", label: "third" },
    ] as OauthAccount[];
    const quota: ProviderRefusal = { at: Date.now(), kind: "limit", message: "Your weekly usage quota has been exhausted.", account: "spent", model: "swe-1-6-slow" };
    const devin = (refusals: readonly ProviderRefusal[], accounts: readonly OauthAccount[] = DEVIN): PlaceDeps => ({
        ...deps({}),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", { onFile: async () => ({ devin: refusals }) }),
        providerAccounts: async (provider) => (provider === "devin" ? [...accounts] : []),
    });
    const turn = { provider: "devin", harness: "native", named: undefined, remembered: "spent", model: "swe-1-6-slow" } as const;

    test("moves onto an account nothing has refused, where the provider publishes no allowance", async () => {
        expect(await offSpentAccount(devin([quota]), turn)).toEqual({
            kind: "move",
            from: "spent",
            to: "second",
            labels: { from: "radarsu@gmail.com", to: "second" },
            reason: `"radarsu@gmail.com" has used up its allowance, and "second" has not been refused`,
            spent: true,
        });
    });

    test("stays with nowhere to go, on an account that can still serve, and for a turn naming another account", async () => {
        const everyone = DEVIN.map((account) => ({ ...quota, account: account.id }));
        expect(await offSpentAccount(devin(everyone), turn)).toEqual({ kind: "keep" });
        expect(await offSpentAccount(devin([]), turn)).toEqual({ kind: "keep" });
        expect(await offSpentAccount(devin([quota]), { ...turn, named: "spent" })).toEqual({ kind: "keep" });
    });

    test("moves a Claude conversation onto proven room, or an unread account once every read one is refused", async () => {
        const claude = (usage: Record<string, AccountUsage>): PlaceDeps => ({
            ...deps(usage),
            providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {
                onFile: async () => ({ claude: [{ ...quota, account: "home", model: undefined }] }),
            }),
        });
        const home = { ...turn, provider: "claude", remembered: "home", model: undefined } as const;
        expect(await offSpentAccount(claude({ spare: reading(100) }), home)).toEqual({ kind: "keep" });
        expect(await offSpentAccount(claude({ spare: reading(20) }), home)).toMatchObject({ kind: "move", to: "spare" });
        // A reading that went stale is no refusal (account-moves.ts, the shinobi-society audit of 2026-11-17).
        expect(await offSpentAccount(claude({}), home)).toMatchObject({ kind: "move", to: "spare" });
    });
});
