import type { AccountUsage, ProviderRefusal, TranslatorAccounts } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { usageContract } from "@intentic/sandbox-contract/contracts/usage.contract";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import { proven, routesClient } from "../../../harness/route-client.testing.js";
import { ACCOUNTS_ALL, type AccountReach } from "../../../secrets/credential-reach.js";
import { providerCapacity, provideCapacityPorts } from "../../../usage/serviceability/capacity-feed.js";
import { codexUsageFromPayload } from "../../../usage/translator-usage.js";
import { grokUsageFromPayload } from "../../../usage/grok/grok-usage.js";
import { judgedAccounts } from "../../../usage/serviceability/serviceability.js";
import { createUsageRoutes, type UsageRoutesDeps } from "../../../usage/usage.routes.js";
import { claudeReading } from "../claude/claude-usage.testing.js";
import { beginPulse, endPulse } from "../../run/turn/turn-pulse.js";
import { resetBudgetPlanner } from "../../run/spend/budget-planner.js";
import { placeCold } from "./account-placement.js";
import { offBlockedAccount } from "./blocked-account.js";
import {
    claudePickModel,
    coldTarget,
    moveDestinationFor,
    moveTarget,
    notePlaced,
    ownerWaitsOnAll,
    pinOrder,
    placementFor,
    type PlacementDeps,
    unnamedAmong,
    unnamedPlacement,
} from "./placement.js";

/* EVERY "WHICH ACCOUNT DOES THIS RUN ON" IS ANSWERED BY ONE MODULE (placement.ts), in four variants: a turn naming no
   account, a move off an account that cannot serve, a cold conversation's re-placement, and a routed request's pin
   order. Each used to be answered by the subsystem that asked, and only two of them counted what already ran on each
   account (2026-11-19). These pin each variant, that the capacity every window draws is the very pick a turn makes,
   and that usage.placement answers the turn its asker would send. */

const OPUS = "claude-opus-5-5";
const NOW_S = Math.floor(Date.now() / 1000);
const account = (id: string, extra: Partial<OauthAccount> = {}): OauthAccount => ({ id, label: id, connectedAt: 0, ...extra });
// A weekly pool `used` points spent, renewing `renewsInH` hours from now, measured a minute ago.
const weekly = (used: number, renewsInH: number): AccountUsage => ({
    groups: allowanceGroups([{ group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 604_800, utilization: used, resetsAt: NOW_S + renewsInH * 3_600 }]),
    measuredAt: Date.now() - 60_000,
});
// A Claude five-hour pool `used` points spent, as the reader files it.
const fiveHour = (used: number): AccountUsage => claudeReading({ five_hour: { utilization: used } });
const limit = (accountId: string, model?: string): ProviderRefusal => ({
    at: Date.now() - 1_000,
    kind: "limit",
    message: "Usage limit reached.",
    account: accountId,
    ...opt("model", model),
});

// What the fan-out planner projects from, with nothing learned: a prior pace for every model.
const PLANNER = {
    burnRates: { ready: async () => {}, tokensPerPoint: () => undefined, modelPace: () => undefined, reading: async () => {}, turnEnded: async () => {} },
    runOuts: { read: async () => ({}), record: async () => {} },
    sandboxSettings: { get: async () => SandboxSettingsSchema.parse({}) },
};

interface Fleet {
    readonly claude?: readonly OauthAccount[];
    // Claude's readings, by account.
    readonly usage?: Record<string, AccountUsage>;
    // Every refusal on file, by provider.
    readonly refusals?: Record<string, readonly ProviderRefusal[]>;
    // The accounts a provider's own door lists (Cursor, Devin, the minted keys, a vendor CLI's sign-ins).
    readonly doors?: Record<string, readonly OauthAccount[]>;
    readonly routed?: Partial<TranslatorAccounts>;
    // Whether the services carry what the planner projects from, as the daemon's do.
    readonly planner?: boolean;
}

const deps = (fleet: Fleet = {}): PlacementDeps => {
    const services: PlacementDeps = {
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list: async () => [...(fleet.claude ?? [])] }),
        claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => ({}) }),
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => fleet.usage ?? {} }),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {
            onFile: async () => fleet.refusals ?? {},
            flapping: async () => new Set(),
            switchOffs: async () => ({}),
        }),
        providerAccounts: async (provider) => [...(fleet.doors?.[provider] ?? [])],
        cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", { accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [], ...fleet.routed }) }),
        providerCatalogs: unstubbed<Services["providerCatalogs"]>("providerCatalogs", {
            claude: { models: async () => ({ models: [], default: OPUS }) },
        }),
        // The verdict's state lines are not what these tests read.
        logger: pino({ level: "silent" }),
    };
    return fleet.planner === true ? { ...services, ...PLANNER } : services;
};

// Six of this sandbox's turns running on one Claude account, for as long as `body` runs.
const crowding = async <T>(accountId: string, body: () => Promise<T>): Promise<T> => {
    const ids = Array.from({ length: 6 }, (_, index) => `crowd-${String(index)}`);
    for (const conversationId of ids) {
        beginPulse({ conversationId, turnId: `t-${conversationId}`, provider: "claude", harness: "native", model: OPUS, account: accountId, startedAt: Date.now() });
    }
    try {
        return await body();
    } finally {
        for (const conversationId of ids) {
            endPulse(conversationId, `t-${conversationId}`);
        }
    }
};

// Two Claude accounts with room, the one reading more of it crowded with this sandbox's turns.
const CROWDED: Fleet = { claude: [account("crowded"), account("quiet")], usage: { crowded: fiveHour(30), quiet: fiveHour(40) } };

describe("a turn naming no account", () => {
    // 2026-11-17: Claude's Ultra plan meters only weekly windows; spending the pool that resets first wastes the least.
    it("runs on the allowance that renews first, unless it is nearly out", async () => {
        const services = deps({ claude: [account("later"), account("sooner")], usage: { later: weekly(30, 144), sooner: weekly(60, 10) } });
        expect((await unnamedPlacement(services, "claude", await services.claudeStore.list(), OPUS))?.id).toBe("sooner");
        const nearlyOut = deps({ claude: [account("later"), account("sooner")], usage: { later: weekly(30, 144), sooner: weekly(95, 10) } });
        expect((await unnamedPlacement(nearlyOut, "claude", await nearlyOut.claudeStore.list(), OPUS))?.id).toBe("later");
    });

    // 2026-12-30: what the picker draws for a new agent. The week alone reset eleven hours before the other's.
    it("runs on the account with a five-hour window that has plenty left, before one metered by the week alone", async () => {
        const rkrohmorath = claudeReading({ five_hour: { utilization: 35, resetsAt: NOW_S + 2 * 3_600 }, seven_day: { utilization: 30, resetsAt: NOW_S + 124 * 3_600 } });
        for (const planner of [true, false]) {
            const services = deps({ claude: [account("radarsu"), account("rkrohmorath")], usage: { radarsu: weekly(73, 113), rkrohmorath }, planner });
            expect(await placementFor(services, "claude", OPUS)).toBe("rkrohmorath");
        }
    });

    it("counts what already runs on each account where the planner carries the provider", async () => {
        await crowding("crowded", async () => {
            const verdictsAlone = deps(CROWDED);
            expect((await unnamedPlacement(verdictsAlone, "claude", await verdictsAlone.claudeStore.list(), OPUS))?.id).toBe("crowded");
            const loaded = deps({ ...CROWDED, planner: true });
            expect((await unnamedPlacement(loaded, "claude", await loaded.claudeStore.list(), OPUS))?.id).toBe("quiet");
        });
    });

    it("places a provider that publishes no allowance by what its accounts have refused, among the ones its loop holds", async () => {
        const services = deps({ doors: { devin: [account("first"), account("second")] }, refusals: { devin: [limit("first", "swe-1-6")] } });
        expect((await unnamedPlacement(services, "devin", [{ id: "first" }, { id: "second" }], "swe-1-6"))?.id).toBe("second");
        // The runtime's own list decides which accounts are candidates: one it cannot serve on is never picked.
        expect((await unnamedPlacement(services, "devin", [{ id: "first" }], "swe-1-6"))?.id).toBe("first");
    });

    // 2026-10-29: ten Devin subagents started at once all went onto the first account nothing had refused, and stayed
    // there until it refused one of them. To the rule, every unrefused Devin account is the same.
    describe("between accounts the rule ranks alike", () => {
        const DEVINS = { doors: { devin: [account("first"), account("second"), account("third")] } };
        const live = [{ id: "first" }, { id: "second" }, { id: "third" }];
        afterEach(() => {
            resetBudgetPlanner();
            endPulse("devin-running", "t-devin-running");
        });

        it("runs on the one fewer of this sandbox's turns run on", async () => {
            beginPulse({ conversationId: "devin-running", turnId: "t-devin-running", provider: "devin", harness: "native", account: "first", startedAt: Date.now() });
            expect((await unnamedPlacement(deps(DEVINS), "devin", live, "swe-1-6"))?.id).toBe("second");
        });

        it("spreads turns placed in the same moment, each counting from the instant it is placed", async () => {
            const services = deps(DEVINS);
            const picks = await Promise.all(
                ["c1", "c2", "c3", "c4"].map(async (conversationId) => (await unnamedPlacement(services, "devin", live, "swe-1-6", { conversationId }))?.id),
            );
            expect(picks).toEqual(["first", "second", "third", "first"]);
        });

        it("counts nothing for a pick that only asks where a turn would go", async () => {
            const services = deps(DEVINS);
            await unnamedPlacement(services, "devin", live, "swe-1-6");
            expect((await unnamedPlacement(services, "devin", live, "swe-1-6"))?.id).toBe("first");
        });

        it("never lifts a busier account over one the rule ranks above it", async () => {
            beginPulse({ conversationId: "devin-running", turnId: "t-devin-running", provider: "devin", harness: "native", account: "first", startedAt: Date.now() });
            const refused = deps({ ...DEVINS, refusals: { devin: [limit("second"), limit("third")] } });
            expect((await unnamedPlacement(refused, "devin", live, "swe-1-6"))?.id).toBe("first");
        });

        it("moves a refused turn onto the least busy of the accounts nothing has refused", async () => {
            const services = deps({ ...DEVINS, refusals: { devin: [limit("first")] } });
            notePlaced(services, { conversationId: "c-placed", provider: "devin", model: "swe-1-6", account: "second" });
            expect(await moveDestinationFor(services, "devin", "swe-1-6", { from: "first", harness: "native" })).toBe("third");
        });
    });

    it("keeps the first account where the verdicts cannot be read", async () => {
        const unreadable: PlacementDeps = {
            ...deps({ claude: [account("one"), account("two")] }),
            accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", {
                read: async () => {
                    throw new Error("disk gone");
                },
            }),
        };
        expect((await unnamedPlacement(unreadable, "claude", [{ id: "one" }, { id: "two" }], OPUS))?.id).toBe("one");
    });

    it("pins a member held to some accounts to the same pick among those, load counted", async () => {
        await crowding("crowded", async () => {
            const services = deps({ claude: [account("crowded"), account("quiet"), account("theirs")], usage: { crowded: fiveHour(30), quiet: fiveHour(40), theirs: fiveHour(50) }, planner: true });
            const rows = await judgedAccounts(services, "claude", { id: OPUS });
            expect((await unnamedAmong(services, "claude", rows, OPUS))?.id).toBe("quiet");
            expect((await unnamedAmong(services, "claude", rows.filter((row) => row.id !== "quiet"), OPUS))?.id).toBe("theirs");
        });
    });
});

describe("a move off an account that cannot serve", () => {
    it("lands only on proven room, never back on the account it leaves", async () => {
        const services = deps({ claude: [account("spent"), account("half"), account("unmeasured")], usage: { spent: fiveHour(100), half: fiveHour(50) } });
        expect(await moveDestinationFor(services, "claude", OPUS, { from: "spent", harness: "native" })).toBe("half");
        expect(await moveDestinationFor(services, "claude", OPUS, { from: "half", harness: "native" })).toBeUndefined();
    });

    it("lands where the planner places the turn once the load is counted, among the accounts the people may use", async () => {
        await crowding("crowded", async () => {
            const services = deps({ ...CROWDED, claude: [account("spent"), ...(CROWDED.claude ?? [])], usage: { ...CROWDED.usage, spent: fiveHour(100) }, planner: true });
            expect(await moveDestinationFor(services, "claude", OPUS, { from: "spent", harness: "native" })).toBe("quiet");
            expect(await moveDestinationFor(services, "claude", OPUS, { from: "spent", harness: "native", allows: (id) => id !== "quiet" })).toBe("crowded");
            const others = (await judgedAccounts(services, "claude", { id: OPUS })).filter((row) => row.id !== "spent");
            expect((await moveTarget(services, "claude", OPUS, others, "spent"))?.id).toBe("quiet");
        });
    });

    // 2026-12-25: a turn moved onto the last 3% of a five-hour window was refused again three minutes later, and three moved
    // onto another account's last 2%, all of it weekly, ran for hours.
    it("lands on a few points of a weekly window but not of a five-hour one, unless the account it leaves is no use at all", async () => {
        const fleet = (left: AccountUsage) => deps({ claude: [account("spent"), account("low")], usage: { spent: fiveHour(100), low: left }, planner: true });
        expect(await moveDestinationFor(fleet(weekly(98, 72)), "claude", OPUS, { from: "spent", harness: "native" })).toBe("low");
        expect(await moveDestinationFor(fleet(fiveHour(99)), "claude", OPUS, { from: "spent", harness: "native" })).toBeUndefined();
        const others = (await judgedAccounts(fleet(fiveHour(99)), "claude", { id: OPUS })).filter((row) => row.id !== "spent");
        expect((await moveTarget(fleet(fiveHour(99)), "claude", OPUS, others, "unservable"))?.id).toBe("low");
        // What a rival with time in it has is where it goes.
        const both = deps({ claude: [account("spent"), account("low"), account("half")], usage: { spent: fiveHour(100), low: fiveHour(99), half: fiveHour(50) }, planner: true });
        expect(await moveDestinationFor(both, "claude", OPUS, { from: "spent", harness: "native" })).toBe("half");
    });

    // 2026-10-29: a Grok Build or Kimi CLI turn refused for a spent sign-in was never moved, because Grok and Kimi Code are
    // routed on their other loops. The move stays among the sign-ins of the turn's own loop.
    it("moves a vendor CLI's turn among that CLI's own sign-ins alone, never onto the translator's or another loop's", async () => {
        const grok = deps({
            doors: { grok: [account("own-xai"), account("build-a", { variant: "grok-build" }), account("build-b", { variant: "grok-build" })] },
            routed: { grok: [{ name: "xai.json", label: "xai" }] },
            refusals: { grok: [limit("build-a")] },
        });
        expect(await moveDestinationFor(grok, "grok", undefined, { from: "build-a", harness: "vendor" })).toBe("build-b");
        expect(await moveDestinationFor(grok, "grok", undefined, { from: "build-b", harness: "vendor", allows: (id) => id !== "build-a" })).toBeUndefined();
        // Grok on OpenCode spends the own xAI sign-in, the only one its loop holds; Grok on Claude Code is the gateway's.
        expect(await moveDestinationFor(grok, "grok", undefined, { from: "own-xai", harness: "opencode" })).toBeUndefined();
        expect(await moveDestinationFor(grok, "grok", undefined, { from: "xai.json", harness: "claude-code" })).toBeUndefined();
        const kimi = deps({
            doors: { kimi: [account("cli-a", { variant: "kimi-cli" }), account("cli-b", { variant: "kimi-cli" })] },
            routed: { kimi: [{ name: "kimi.json", label: "kimi" }] },
            refusals: { kimi: [limit("cli-a")] },
        });
        expect(await moveDestinationFor(kimi, "kimi", "kimi-k3", { from: "cli-a", harness: "vendor" })).toBe("cli-b");
        expect(await moveDestinationFor(kimi, "kimi", "kimi-k3", { from: "kimi.json", harness: "claude-code" })).toBeUndefined();
    });
});

describe("a cold conversation's re-placement", () => {
    it("moves an unpinned Devin conversation back to the free plan only on a model it offers", async () => {
        const services = deps({ doors: { devin: [
            account("pro", { freeTier: false, models: ["shared", "pro-only"] }),
            account("free", { freeTier: true, models: ["shared"] }),
        ] } });
        const turn = { provider: "devin", harness: "native", remembered: "pro", named: undefined, model: "shared", pinned: false, cold: true } as const;
        expect(await placeCold(services, turn)).toMatchObject({ kind: "move", to: "free" });
        expect(await placeCold(services, { ...turn, pinned: true })).toEqual({ kind: "keep" });
        expect(await placeCold(services, { ...turn, cold: false })).toEqual({ kind: "keep" });
        expect(await placeCold(services, { ...turn, model: "pro-only" })).toEqual({ kind: "keep" });
        const changed = { ...turn, remembered: "free", model: "pro-only" };
        expect(await offBlockedAccount(services, changed)).toMatchObject({ kind: "move", to: "pro" });
        expect(await offBlockedAccount(services, { ...changed, named: "free" })).toEqual({ kind: "keep" });
    });

    it("keeps a cold turn on its free account while it has room, even if a subscription has more", async () => {
        const services = deps({ doors: { grok: [
            account("pro", { variant: "grok-build", usage: weekly(0, 1) }),
            account("free", { variant: "grok-build", usage: { ...weekly(99, 120), freeTier: true } }),
        ] } });
        const turn = { provider: "grok", harness: "vendor", remembered: "free", named: undefined, model: "shared", pinned: false, cold: true } as const;
        expect(await placeCold(services, turn)).toEqual({ kind: "keep" });
        expect(await placeCold(services, { ...turn, remembered: "pro" })).toMatchObject({ kind: "move", to: "free" });
    });

    it("is offered proven room alone, the planner's pick first", async () => {
        await crowding("crowded", async () => {
            const fleet = { claude: [account("here"), account("crowded"), account("quiet"), account("unmeasured")], usage: { here: fiveHour(80), crowded: fiveHour(30), quiet: fiveHour(40) } };
            const others = async (services: PlacementDeps) => (await judgedAccounts(services, "claude", { id: OPUS })).filter((row) => row.id !== "here");
            const verdictsAlone = deps(fleet);
            expect((await coldTarget(verdictsAlone, "claude", OPUS, await others(verdictsAlone)))?.id).toBe("crowded");
            const loaded = deps({ ...fleet, planner: true });
            expect((await coldTarget(loaded, "claude", OPUS, await others(loaded)))?.id).toBe("quiet");
            const unmeasured = (await others(verdictsAlone)).filter((row) => row.id === "unmeasured");
            expect(await coldTarget(verdictsAlone, "claude", OPUS, unmeasured)).toBeUndefined();
        });
    });
});

describe("a routed request's pin order", () => {
    it("uses ChatGPT Free for shared models and respects both the model list and per-model limits", async () => {
        const free = codexUsageFromPayload({
            plan_type: "free",
            rate_limit: { primary_window: { used_percent: 99, limit_window_seconds: 2_592_000 } },
            model_usage: { limited: { available: false } },
        });
        const services = deps({
            routed: {
                codex: [
                    { name: "team", label: "team", models: ["shared", "limited", "team-only"], usage: weekly(0, 1) },
                    { name: "free", label: "free", models: ["shared", "limited"], usage: free },
                ],
            },
        });
        expect(await pinOrder(services, "codex", "shared")).toEqual(["free", "team"]);
        expect(await placementFor(services, "codex", "limited")).toBe("team");
        expect(await pinOrder(services, "codex", "team-only")).toEqual(["team"]);
    });

    it("prefers an eligible free Grok sign-in on either loop until xAI refuses its unmetered quota", async () => {
        const free = grokUsageFromPayload({ subscription_tier: "Free", config: {} });
        const paid = weekly(0, 1);
        const fleet = (refusals: ProviderRefusal[] = []) => deps({
            doors: { grok: [
                account("paid-cli", { variant: "grok-build", models: ["shared", "paid-only"], usage: paid }),
                account("free-cli", { variant: "grok-build", models: ["shared"], usage: free }),
            ] },
            routed: { grok: [
                { name: "paid.json", label: "paid", models: ["shared", "paid-only"], usage: paid },
                { name: "free.json", label: "free", models: ["shared"], usage: free },
            ] },
            refusals: { grok: refusals },
        });
        for (const [loop, first, fallback] of [["vendor", "free-cli", "paid-cli"], ["claude-code", "free.json", "paid.json"]] as const) {
            expect(await placementFor(fleet(), "grok", "shared", { loop })).toBe(first);
            expect(await placementFor(fleet(), "grok", "paid-only", { loop })).toBe(fallback);
            const spent = fleet([{ ...limit(first, "shared"), unmetered: true }]);
            expect(await placementFor(spent, "grok", "shared", { loop })).toBe(fallback);
        }
        const move = { from: "previous", harness: "vendor" } as const;
        expect(await moveDestinationFor(fleet(), "grok", "shared", move)).toBe("free-cli");
        expect(await moveDestinationFor(fleet(), "grok", "paid-only", move)).toBe("paid-cli");
        const refused = fleet([{ ...limit("free-cli", "shared"), unmetered: true }]);
        expect(await moveDestinationFor(refused, "grok", "shared", move)).toBe("paid-cli");
    });

    it("spends every eligible free Google allowance before a paid one, even with one percent left", async () => {
        const shared = "gemini-3.8-flash-high";
        const paidOnly = "gemini-4-argon-high";
        const free = (name: string, used: number) => ({ name, label: name, models: [shared], usage: { ...weekly(used, 144), freeTier: true } });
        const services = deps({
            routed: {
                gemini: [
                    { name: "paid", label: "paid", models: [shared, paidOnly], usage: { ...weekly(0, 1), freeTier: false } },
                    free("nearly-out", 99),
                    free("spent", 100),
                    { ...free("benched", 0), cooling: { until: NOW_S + 600 } },
                    free("open", 60),
                ],
            },
        });

        expect(await pinOrder(services, "gemini", shared)).toEqual(["open", "nearly-out", "paid", "spent"]);
        expect(await placementFor(services, "gemini", shared)).toBe("open");
        expect(await pinOrder(services, "gemini", paidOnly)).toEqual(["paid"]);
        expect(await placementFor(services, "gemini", shared, { allows: (id) => id === "paid" || id === "spent" })).toBe("paid");
    });

    // 2026-11-13: a spent account left out of the order was never asked again, so its refusal was never settled.
    it("asks every account that can serve best first, then the spent ones refused longest ago, two at most", async () => {
        const reading = (used: number): AccountUsage => weekly(used, 48);
        const services = deps({
            routed: {
                codex: [
                    { name: "busy.json", label: "busy", usage: reading(80) },
                    { name: "roomy.json", label: "roomy", usage: reading(10) },
                    { name: "unread.json", label: "unread" },
                    { name: "spent-new.json", label: "spent-new", usage: reading(20) },
                    { name: "spent-old.json", label: "spent-old", usage: reading(20) },
                    { name: "spent-oldest.json", label: "spent-oldest", usage: reading(20) },
                    { name: "benched.json", label: "benched", cooling: { until: NOW_S + 3_600, reason: "rested" } },
                ],
            },
            refusals: {
                codex: [
                    { ...limit("spent-new.json"), at: Date.now() - 1_000, resetsAt: NOW_S + 3_600 },
                    { ...limit("spent-old.json"), at: Date.now() - 5_000, resetsAt: NOW_S + 3_600 },
                    { ...limit("spent-oldest.json"), at: Date.now() - 9_000, resetsAt: NOW_S + 3_600 },
                ],
            },
        });
        expect(await pinOrder(services, "codex", "gpt-6.1-sol")).toEqual(["roomy.json", "busy.json", "unread.json", "spent-oldest.json", "spent-old.json"]);
        // The gateway's own narrowing (an account the translator knows by a prefix) applies before the probes are counted.
        expect(await pinOrder(services, "codex", "gpt-6.1-sol", (id) => id !== "spent-oldest.json")).toEqual(["roomy.json", "busy.json", "unread.json", "spent-old.json", "spent-new.json"]);
    });

    // Google refuses such an account every request until its owner acts (translator-verification.ts).
    describe("an account Google wants its owner to verify", () => {
        const VERIFY = { reason: "Verify your account to continue.", verify: "https://accounts.google.com/v3/signin/continue?plt=x" };
        const waiting = (name: string) => ({ name, label: name, cooling: VERIFY });

        it("is never in the pin order, nor the placement a window draws", async () => {
            const services = deps({ routed: { gemini: [waiting("verify.json"), { name: "free.json", label: "free" }] } });
            expect(await pinOrder(services, "gemini", "gemini-3-pro")).toEqual(["free.json"]);
            expect(await placementFor(services, "gemini", "gemini-3-pro")).toBe("free.json");
            expect(await ownerWaitsOnAll(services, "gemini", "gemini-3-pro")).toEqual([]);
        });

        it("is named where every account left waits on its owner or cannot serve at all, so nothing is sent unpinned", async () => {
            const services = deps({
                routed: { gemini: [waiting("one.json"), waiting("two.json"), { name: "benched.json", label: "benched", cooling: { reason: "no project" } }] },
            });
            expect(await pinOrder(services, "gemini", "gemini-3-pro")).toEqual([]);
            expect(await ownerWaitsOnAll(services, "gemini", "gemini-3-pro")).toEqual(["one.json", "two.json"]);
        });

        it("names none while a spent account is left to probe, or none waits on its owner", async () => {
            const spent = { name: "spent.json", label: "spent", usage: weekly(20, 48) };
            const services = deps({ routed: { gemini: [waiting("one.json"), spent] }, refusals: { gemini: [{ ...limit("spent.json"), resetsAt: NOW_S + 3_600 }] } });
            expect(await ownerWaitsOnAll(services, "gemini", "gemini-3-pro")).toEqual([]);
            expect(await ownerWaitsOnAll(deps({ routed: { gemini: [{ name: "benched.json", label: "benched", cooling: { reason: "no project" } }] } }), "gemini", "gemini-3-pro")).toEqual([]);
        });
    });
});

describe("the placement every window draws", () => {
    it("is the very pick a turn naming no account makes, load counted", async () => {
        await crowding("crowded", async () => {
            const services = deps({ ...CROWDED, planner: true });
            const undo = provideCapacityPorts({ placementOf: (provider, model, narrow) => placementFor(services, provider, model, narrow) });
            try {
                const capacity = await providerCapacity(services, "claude");
                // What a Claude turn naming no account runs on (harness-credentials.ts): the store's accounts, judged for the
                // catalog's default model.
                const turn = await unnamedPlacement(services, "claude", await services.claudeStore.list(), (await claudePickModel(services, undefined))?.id);
                expect(capacity.placement).toBe("quiet");
                expect(turn?.id).toBe(capacity.placement);
            } finally {
                undo();
            }
        });
    });
});

// 2026-11-19: usage.placement answered the sandbox-wide pick on the default loop, and a window whose rows left that
// account out (a member held to some accounts, a loop whose sign-ins are its own) predicted its own pick instead.
describe("usage.placement", () => {
    const ann = "ann@example.com";
    // Ann may run on Claude's "theirs" alone; nobody limits the owner.
    const reach = async (_conversation: string | undefined, also: readonly string[] = []): Promise<AccountReach> =>
        also.includes(ann) ? { kind: "some", lists: [new Set(["claude:theirs"])], who: [ann] } : ACCOUNTS_ALL;
    const client = (fleet: Fleet, identity?: ReturnType<typeof proven>) => {
        const services = deps(fleet);
        const undo = provideCapacityPorts({ placementOf: (provider, model, narrow) => placementFor(services, provider, model, narrow) });
        const routes = createUsageRoutes(unstubbed<UsageRoutesDeps>("usage deps", { ...services, accountReach: reach }));
        return { api: routesClient(usageContract, routes, identity), undo };
    };

    it("answers the asker's own turn: among the accounts they may run on", async () => {
        const fleet: Fleet = { claude: [account("owners"), account("theirs")], usage: { owners: fiveHour(10), theirs: fiveHour(60) } };
        const owner = client(fleet);
        try {
            expect(await owner.api.placement({ provider: "claude" })).toMatchObject({ account: "owners", narrowed: true });
        } finally {
            owner.undo();
        }
        const member = client(fleet, proven(ann, "collaborator"));
        try {
            expect(await member.api.placement({ provider: "claude", model: OPUS })).toMatchObject({ account: "theirs", narrowed: true });
            expect(await member.api.placement({ provider: "devin" })).toEqual({ judgedAt: expect.any(Number), narrowed: true });
        } finally {
            member.undo();
        }
    });

    it("answers on the loop asked about: a vendor CLI's own sign-ins, or the subscriptions the gateway pins", async () => {
        const fleet: Fleet = {
            doors: { kimi: [account("cli-a", { variant: "kimi-cli" }), account("cli-b", { variant: "kimi-cli" })] },
            routed: { kimi: [{ name: "sub-a.json", label: "sub-a", usage: weekly(90, 48) }, { name: "sub-b.json", label: "sub-b", usage: weekly(10, 48) }] },
            refusals: { kimi: [limit("cli-a")] },
        };
        const owner = client(fleet);
        try {
            expect(await owner.api.placement({ provider: "kimi", loop: "vendor" })).toMatchObject({ account: "cli-b" });
            expect(await owner.api.placement({ provider: "kimi" })).toMatchObject({ account: "sub-b.json" });
            // A loop this daemon does not know is the provider's default.
            expect(await owner.api.placement({ provider: "kimi", loop: "a-loop-from-later" })).toMatchObject({ account: "sub-b.json" });
        } finally {
            owner.undo();
        }
    });
});
