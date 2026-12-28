import type { ProviderRefusal, AccountUsage, AllowanceGroup } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { opt } from "../../../opt.js";
import { memoryProviderRefusalStore } from "../../../usage/provider-refusals.js";
import { recordingLogger } from "../../../harness/route-fakes.testing.js";
import { recordingTurnStores, services } from "../../../harness/route-services.testing.js";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import { providerOutage, recordProviderFailure, recordProviderSuccess } from "../../../usage/serviceability/provider-health.js";
import type { FailureWrite } from "./classify-failure.js";
import { beginPulse, endPulse } from "../turn/turn-pulse.js";
import { fileAccountUsage, fileFailureWrites, providerAnswered, recordFrame, type TurnActivity, turnActivity } from "./frame-effects.js";

afterEach(() => recordProviderSuccess("effects-provider"));

// The turn's stores, recording, over the harness's services; `extra` replaces whole seams a case is about.
const recorded = (extra: Parameters<typeof services>[0] = {}) => {
    const stores = recordingTurnStores();
    const { lines, logger } = recordingLogger();
    const warnings = () => lines.filter((line) => line["level"] === "warn").map((line) => line["message"]);
    return { deps: services({ ...stores.overrides, logger, ...extra }), writes: stores.writes, warnings };
};

const rejecting = async (): Promise<never> => {
    throw new Error("disk full");
};

const PLAN = { id: PLAN_GROUP, gates: "all" } as const;
const plan = (...days: number[]) => days.map((length) => ({ group: PLAN, periodSeconds: length * 86_400, utilization: 0 }));
const usage = (...windows: Parameters<typeof allowanceGroups>[0]): AccountUsage => ({ groups: allowanceGroups(windows), measuredAt: 1 });
const groups: AllowanceGroup[] = allowanceGroups([{ group: PLAN, periodSeconds: 18_000, utilization: 42 }]);

test("a frame's writes: the reading it carried, a pre-group daemon's too, and a row for a plan or a failure alone", async () => {
    const { deps, writes } = recorded();
    const rows: TurnActivity[] = [];
    const frames: AgentEvent[] = [
        { kind: "allowance_usage", groups },
        { kind: "account_usage", windows: [{ kind: "five_hour", utilization: 42, gates: "all" }] },
        { kind: "plan", requestId: "r-1", text: "1. go" },
        { kind: "delta", text: "no row" },
        { kind: "error", code: "codex-advisory", message: "no row: the turn went on" },
        { kind: "error", code: "rate_limit", message: "spent" },
    ];
    for (const frame of frames) {
        recordFrame(deps, frame, { provider: "claude", account: "acct", record: (row) => void rows.push(row) });
    }
    const filed = { provider: "claude", account: "acct", usage: { groups, measuredAt: expect.any(Number) } };
    await waitFor(() => expect(writes.headroomRecords).toStrictEqual([filed, filed]), SETTLES);
    expect(rows).toStrictEqual([
        { type: "turn.plan", content: "1. go", extra: { requestId: "r-1" } },
        { type: "turn.error", outcome: "error", error: "spent" },
    ]);
});

test("the turn's rows carry its identity, the title as it stands at each row, and the session once there is one", async () => {
    const { deps, writes } = recorded();
    const input = { prompt: "ship it", conversationId: "effects-rows", origin: { automationId: "nightly", provider: "schedule" } };
    await beginTurn(deps.conversations, { conversationId: "effects-rows", isolated: false, prompt: "ship it", profile: { agent: "claude", harness: "native" } }, 1);
    const sessions: string[] = [];
    const attribution = { account: "acct", actor: "ada@example.com" };
    const record = turnActivity(deps, { input, provider: "claude", turnId: "t-1", attribution, sessionId: () => sessions.at(-1) });

    record({ type: "turn.started", content: "ship it" });
    sessions.push("s-1");
    await deps.agents.setTitle("effects-rows", "Renamed", "user");
    record({ type: "turn.completed" });

    const identity = { provider: "claude", direction: "system" as const, turnId: "t-1", ...attribution, conversationId: "effects-rows", origin: input.origin };
    expect(writes.activity).toStrictEqual([
        { ...identity, title: "Ship it", type: "turn.started", content: "ship it" },
        { ...identity, sessionId: "s-1", title: "Renamed", type: "turn.completed" },
    ]);
});

// Filed a minute ago, and answered by a request sent now: what was filed before the request went out is what it settles.
const FILED = Date.now() - 60_000;
const spentOn = (model: string, account?: string): ProviderRefusal => ({ at: FILED, kind: "limit", message: "spent", model, ...opt("account", account) });

// The models still refused on a provider once a turn on it was answered, over the real refusal ledger.
const standingAfter = async (
    answer: { readonly provider: string; readonly account?: string; readonly model: string },
    refused: readonly ProviderRefusal[],
    readings: Record<string, AccountUsage> = {},
): Promise<(string | undefined)[]> => {
    const ledger = memoryProviderRefusalStore({ [answer.provider]: refused });
    const settled = Promise.withResolvers<void>();
    const base = recorded().deps;
    const { deps } = recorded({
        headroom: { ...base.headroom, read: async () => readings },
        providerRefusals: { ...ledger, settle: async (...args: Parameters<typeof ledger.settle>) => ledger.settle(...args).finally(settled.resolve) },
    });
    providerAnswered(deps, answer.provider, answer.account, answer.model, Date.now());
    await settled.promise;
    return ((await ledger.onFile())[answer.provider] ?? []).map(({ model }) => model);
};

describe("an answer", () => {
    const sol = spentOn("gpt-6.1-sol");
    const opus = spentOn("claude-opus-4-6", "acct");

    test("ends the provider's outage and clears the seat's mark", async () => {
        const { deps, writes } = recorded();
        recordProviderFailure("effects-provider");
        providerAnswered(deps, "effects-provider", "acct", undefined);
        expect(providerOutage("effects-provider")).toBeUndefined();
        await waitFor(() => expect(writes.refusalsCleared).toStrictEqual([{ provider: "effects-provider", account: "acct" }]), SETTLES);
        expect(writes.seatsCleared).toStrictEqual(["acct"]);
    });

    test("settles what was refused for the model that answered and the account refused outright, and no other model", async () => {
        const refused: ProviderRefusal[] = [{ at: FILED, kind: "entitlement", message: "[role_forbidden]", account: "acct" }, spentOn("composer-2.5", "acct"), opus];
        expect(await standingAfter({ provider: "cursor", account: "acct", model: "composer-2.5" }, refused)).toEqual([opus.model]);
    });

    test("with no model named leaves a model's spent allowance standing", async () => {
        expect(await standingAfter({ provider: "codex", model: "" }, [sol])).toEqual([sol.model]);
    });

    /* An answer on a model that shares its allowance. 2026-10-20: a Luna turn went through while Sol stayed refused over the
       same allowance, and every Codex account read spent. A routed turn names its subscription's label, the key of no
       reading: every reading of the provider speaks, and each must show it. */
    const luna = { provider: "codex", account: "codex-subscription", model: "gpt-6-luna" };
    const own = { group: { id: "entitlement:gpt-6.1-sol", gates: { models: ["gpt-6.1-sol"] } }, id: "entitlement:gpt-6.1-sol", utilization: 0 };
    test.each<[string, Parameters<typeof standingAfter>, string[]]>([
        ["settles another model whose every pool it spends too", [luna, [sol], { "codex:codex-team.json": usage(...plan(0.2, 7)), "codex:codex-free.json": usage(...plan(30)) }], []],
        [
            "leaves a model alone where any pool it spends is its own",
            [
                { provider: "claude", account: "acct", model: "claude-haiku-4-5" },
                [spentOn("claude-sonnet-4-6", "acct"), opus],
                { acct: usage(...plan(0.2, 7), { group: PLAN, periodSeconds: 604_800, gates: { models: ["Opus"] }, label: "Opus", utilization: 0 }) },
            ],
            ["claude-opus-4-6"],
        ],
        ["settles nothing more where the readings disagree", [luna, [sol], { "codex:codex-team.json": usage(...plan(0.2)), "codex:codex-free.json": usage(...plan(30), own) }], ["gpt-6.1-sol"]],
        ["settles nothing more where nothing is read", [luna, [sol]], ["gpt-6.1-sol"]],
    ])("%s", async (_case, args, standing) => {
        expect(await standingAfter(...args)).toEqual(standing);
    });
});

describe("an account reading", () => {
    test("is filed under the account that served, and nowhere without one", async () => {
        const { deps, writes } = recorded();
        await fileAccountUsage(deps, "claude", "acct", groups);
        await fileAccountUsage(deps, "claude", undefined, groups);
        expect(writes.headroomRecords.map(({ account }) => account)).toStrictEqual(["acct"]);
        expect(writes.headroomRefreshes).toStrictEqual([]);
    });

    test("on a routed provider goes under the subscription's shared key, or has every file re-read", async () => {
        const shared = recorded({ cliProxy: { sharedUsageKey: async () => "codex-shared" } });
        await fileAccountUsage(shared.deps, "codex", "ignored", groups);
        expect(shared.writes.headroomRecords.map(({ account }) => account)).toStrictEqual(["codex-shared"]);
        const unshared = recorded();
        await fileAccountUsage(unshared.deps, "codex", undefined, groups);
        expect(unshared.writes.headroomRefreshes).toStrictEqual([{ scope: { providers: ["codex"] }, maxAgeMs: 0 }]);
        expect(unshared.writes.headroomRecords).toStrictEqual([]);
    });
});

const refusal = (kind: Extract<FailureWrite, { kind: "provider-refusal" }>["refusal"]["kind"], account?: string): Extract<FailureWrite, { kind: "provider-refusal" }> => ({
    kind: "provider-refusal",
    provider: "claude",
    refusal: { at: 5, kind, message: kind, account, model: "opus" } as Extract<FailureWrite, { kind: "provider-refusal" }>["refusal"],
});

test("a classification's writes each reach the store that keeps them", async () => {
    const { deps, writes } = recorded();
    const refresh = { scope: { providers: ["cursor" as const], account: "acct" }, maxAgeMs: 0 };
    await fileFailureWrites(deps, [refusal("limit", "acct"), { kind: "headroom-refresh", options: refresh }, refusal("plan", "acct"), { kind: "seat-refusal", account: "acct", reason: "off" }]);
    expect(writes.providerRefusals.map((write) => write.refusal.kind)).toStrictEqual(["limit", "plan"]);
    expect(writes.headroomRefreshes).toStrictEqual([refresh]);
    expect(writes.seatsRefused).toStrictEqual([{ account: "acct", reason: "off" }]);
});

test("a store that refuses a write costs its own warning, never the turn", async () => {
    const base = services();
    const { deps, warnings } = recorded({
        providerRefusals: { ...base.providerRefusals, settle: rejecting, record: rejecting },
        claudeSeats: { ...base.claudeSeats, clear: rejecting, refuse: rejecting },
        cliProxy: { sharedUsageKey: rejecting },
    });
    await fileAccountUsage(deps, "codex", undefined, groups);
    await fileFailureWrites(deps, [refusal("plan"), { kind: "seat-refusal", account: "acct", reason: "off" }]);
    providerAnswered(deps, "claude", "acct", undefined);
    await waitFor(() => expect(warnings()).toHaveLength(5), SETTLES);
});

// A spent allowance's refusal is also the moment its window ran out: what the next spawn listing quotes beside the figure.
test("a spent allowance notes the run-out against the agents on the exhausted account then, and no other refusal does", async () => {
    const runOuts: unknown[] = [];
    const { deps } = recorded({ runOuts: { read: async () => ({}), record: async (_provider, runOut) => void runOuts.push(runOut) } });
    for (const account of ["a", "b"]) {
        beginPulse({ conversationId: account, turnId: account, provider: "claude", harness: "native", account, model: "opus", startedAt: 1 });
    }
    try {
        await fileFailureWrites(deps, [refusal("auth", "a"), refusal("plan", "a")]);
        expect(runOuts).toStrictEqual([]);
        const filed = fileFailureWrites(deps, [refusal("limit", "a")]);
        // The refused runtime can finish while the account readings are still loading.
        endPulse("a", "a");
        await filed;
        expect(runOuts).toMatchObject([{ at: 5, account: "a", models: { opus: 1 } }]);
    } finally {
        endPulse("a", "a");
        endPulse("b", "b");
    }
});
