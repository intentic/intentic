import type { AccountUsage, ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { type ProviderCapacity, ProviderCapacitySchema } from "@intentic/sandbox-contract/schemas/providers/capacity";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { Services } from "../../composition.js";
import { recordingLogger } from "../../harness/route-fakes.testing.js";
import { capacitySnapshot, onCapacity, provideCapacityPorts, providerCapacity, type CapacityFeedDeps } from "./capacity-feed.js";
import { type CapacityWatchDeps, watchCapacity } from "./capacity-watch.js";
import type { PlanRefusal } from "../refusal-ends.js";
import { providerDegraded, recordProviderFailure, recordProviderSuccess } from "./provider-health.js";

// Two Claude accounts: one read with room, one read full in a five-hour window that resets soon, with the provider's
// refusal on file for it.
const now = Date.now();
const soon = Math.floor(now / 1000) + 1;
const later = Math.floor(now / 1000) + 86_400;
const reading = (fiveHour: number, resetsAt: number): AccountUsage => ({
    measuredAt: now - 30_000,
    groups: [
        {
            id: "plan",
            gates: "all",
            windows: [
                { id: "plan:7d", utilization: 20, resetsAt: later, periodSeconds: 7 * 86_400, gates: "all" },
                { id: "plan:5h", utilization: fiveHour, resetsAt, periodSeconds: 5 * 3_600, gates: "all", within: "plan:7d" },
            ],
        },
    ],
});
const refused: ProviderRefusal = { at: now - 20_000, kind: "limit", account: "b", message: "You've hit your limit", resetsAt: soon };

const deps = (over: Partial<CapacityFeedDeps> = {}): CapacityFeedDeps =>
    unstubbed<CapacityFeedDeps>("deps", {
        claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
            list: async () => [
                { id: "a", label: "Work", connectedAt: 0 },
                { id: "b", label: "Home", connectedAt: 0 },
            ],
        }),
        claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => ({}) }),
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => ({ a: reading(40, later), b: reading(100, soon) }) }),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {
            onFile: async () => ({ claude: [refused] }),
            offPlan: async () => [],
            switchOffs: async () => ({}),
            onChange: () => () => undefined,
        }),
        ...over,
    });

test("a provider's capacity is every fact judged, each verdict, where an unnamed turn runs and when the clock changes it", async () => {
    const capacity = await providerCapacity(deps(), "claude", now, { placementOf: async () => "a", degradedOf: () => undefined });
    expect(capacity.accounts.map(({ account, label, state }) => ({ account, label, state }))).toEqual([
        { account: "a", label: "Work", state: { kind: "ready", room: 60, renewsAt: later, spend: "closing" } },
        { account: "b", label: "Home", state: { kind: "spent", reopensAt: soon } },
    ]);
    expect(capacity).toMatchObject({ provider: "claude", judgedAt: now, refusals: [refused], placement: "a", validUntil: soon * 1000 });
    expect(capacity.degraded).toBeUndefined();
    // Judged again past the reset, the window and the refusal are both over.
    const after = await providerCapacity(deps(), "claude", soon * 1000 + 1, {});
    expect(after.accounts.map((account) => account.state)).toEqual([
        { kind: "ready", room: 60, renewsAt: later, spend: "closing" },
        { kind: "ready", room: 80, renewsAt: later, spend: "closing" },
    ]);
    expect(after.seq).toBeGreaterThan(capacity.seq);
    expect(after.validUntil).toBe(later * 1000);
});

test("the editor receives each sign-in's tier and model list even when the provider publishes no meter", async () => {
    const services = deps({
        providerAccounts: async () => [
            { id: "paid", label: "Pro", connectedAt: 1, freeTier: false, models: ["shared", "pro-only"] },
            { id: "free", label: "Free", connectedAt: 2, freeTier: true, models: ["shared"] },
        ],
    });
    const capacity = ProviderCapacitySchema.parse(await providerCapacity(services, "devin", now, {}));
    expect(capacity.accounts).toMatchObject([
        { account: "paid", freeTier: false, models: ["shared", "pro-only"], state: { kind: "unknown" } },
        { account: "free", freeTier: true, models: ["shared"], state: { kind: "unknown", freeTier: true } },
    ]);
});

// A window picks an account by the same facts (doorFacts), so a model an account's plan was refused reaches it on that
// account, and never among the refusals, which an older window judges the whole account by.
test("a model an account's plan was refused is on that account's facts, and leaves its verdict and the refusals alone", async () => {
    const offPlan: PlanRefusal = { at: now, kind: "plan", message: "not on your plan", account: "a", model: "claude-opus-5-5" };
    const capacity = await providerCapacity(
        deps({
            providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {
                onFile: async () => ({ claude: [refused] }),
                offPlan: async () => [offPlan],
                switchOffs: async () => ({}),
            }),
        }),
        "claude",
        now,
        {},
    );
    expect(capacity.accounts.map(({ account, refusedModels, state }) => [account, refusedModels, state.kind])).toEqual([
        ["a", ["claude-opus-5-5"], "ready"],
        ["b", undefined, "spent"],
    ]);
    expect(capacity.refusals).toEqual([refused]);
});

test("the snapshot holds every provider with an account or a refusal on file, and none without", async () => {
    const undo = provideCapacityPorts({ placementOf: async (provider) => (provider === "claude" ? "a" : undefined) });
    try {
        const snapshot = await capacitySnapshot(
            deps({
                providerAccounts: async () => [],
                cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", { accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [] }) }),
            }),
            now,
        );
        expect(snapshot.providers.map((capacity) => [capacity.provider, capacity.placement])).toEqual([["claude", "a"]]);
    } finally {
        undo();
    }
});

// The breaker in memory (provider-health.ts) tells the capacity whether its wait was opened by a throttle or an outage,
// and every change of it reaches a listening window without anything else moving (2026-11-19).
test("a provider's throttle reaches a listening window as one, and its end as nothing failing", async () => {
    const heard: ProviderCapacity[] = [];
    const watching: CapacityWatchDeps = {
        ...deps(),
        headroom: unstubbed<Services["headroom"]>("headroom", { onChange: () => () => undefined, refresh: async () => undefined }),
        logger: recordingLogger().logger,
    };
    jest.useFakeTimers();
    const undo = provideCapacityPorts({ degradedOf: providerDegraded });
    const unhear = onCapacity((capacity) => heard.push(capacity));
    const stop = watchCapacity(watching);
    try {
        const { retryAt } = recordProviderFailure("claude", Date.now(), "throttle");
        await advanceTimersByTimeAsync(1_000);
        expect(heard.at(-1)?.degraded).toEqual({ cause: "throttle", retryAt, attempt: 0 });
        recordProviderSuccess("claude");
        const said = heard.length;
        await advanceTimersByTimeAsync(1_000);
        expect(heard.length).toBeGreaterThan(said);
        expect(heard.at(-1)?.degraded).toBeUndefined();
    } finally {
        jest.useRealTimers();
        recordProviderSuccess("claude");
        stop();
        unhear();
        undo();
    }
});
