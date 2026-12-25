import type { AccountUsage, ProviderRefusal, UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { codexConnectedProxy, services, withTranslator } from "../../../harness/route-services.testing.js";
import { spawnBlocked, spawnableProviders, spawnCatalogText } from "../spawn-catalog.js";
import { beginPulse, endPulse } from "../../run/turn/turn-pulse.js";
import { unstubbed } from "@intentic/testing";
import type { ProviderRefusalStore } from "../../../usage/provider-refusals.js";

const PLAN = { id: PLAN_GROUP, gates: "all" } as const;
const window = (over: Partial<UsageWindow> & Pick<UsageWindow, "id">): UsageWindow => ({ utilization: 10, gates: "all", ...over });
const weekly = (utilization: number, over: Partial<UsageWindow> = {}): UsageWindow => window({ id: "plan:7d", label: "Weekly", periodSeconds: 604_800, utilization, ...over });
const opusOnly = (utilization: number): UsageWindow => weekly(utilization, { id: "plan:7d:opus", label: "Opus", gates: { models: ["opus"] } });
// A minute before the real clock the listing judges at, so a reading taken at T + n is current and a reset at S + n ahead.
const T = Date.now() - 60_000;
const S = Math.floor(Date.now() / 1000);
const usage = (...windows: UsageWindow[]): AccountUsage => ({ groups: windows.length === 0 ? [] : [{ ...PLAN, windows }], measuredAt: T });

// Claude connected with these accounts and nothing else; testProviderCatalogs answers for every provider, so readiness
// alone decides which rows appear.
const claudeOnly = (accounts: Record<string, AccountUsage>) =>
    services({
        claudeStore: { list: async () => Object.keys(accounts).map((id) => ({ id, label: id })) as never },
        accountUsage: { read: async () => accounts, record: async () => {}, markUnread: async () => undefined, contradict: async () => undefined, clear: async () => {} },
    });
const rowOf = async (composed: Parameters<typeof spawnableProviders>[0], id: string) => (await spawnableProviders(composed)).find((row) => row.id === id);

const unread = { since: T + 2_000, reason: "Verify your account to continue." };
test.each([
    // One account with room is enough to run the turn.
    ["the roomiest account's", { tired: usage(weekly(91)), fresh: usage(weekly(40)) }, { percentLeft: 60, account: "fresh", readAt: T }],
    ["the pool's, named, where the plan meters it apart", { one: usage(opusOnly(25)) }, { percentLeft: 75, pool: "Opus", account: "one", readAt: T }],
    // 2026-12-05: "weekly 26% left (Fable 100% left)" read as a second, untouched pool, and nine children moved to Fable.
    ["never a slice roomier than the allowance it sits inside", { one: usage(weekly(74), opusOnly(0)) }, { percentLeft: 26, account: "one", readAt: T }],
    // Claude once sat at "17% left" for hours on a reading that could no longer be re-read.
    ["one that can be re-read over a roomier one that cannot", { stuck: { ...usage(weekly(10)), unread }, live: usage(weekly(83)) }, { percentLeft: 17, account: "live", readAt: T }],
    ["a stale one, marked, when it is all there is", { stuck: { ...usage(weekly(83)), unread } }, { percentLeft: 17, account: "stuck", readAt: T, stale: unread }],
    ["how many accounts can serve, once any cannot", { fresh: usage(weekly(17)), spent: usage(weekly(100, { resetsAt: S + 9_000 })) }, { percentLeft: 83, account: "fresh", readAt: T, fleet: { ready: 1, total: 2, backAt: S + 9_000 } }],
    // No reading is not no allowance: an account nothing measured keeps its model listed.
    ["none, the model still listed, where nothing measured it", { never_polled: usage() }, undefined],
])("the figure beside a model is %s", async (_whose, accounts: Record<string, AccountUsage>, headroom) => {
    const claude = await rowOf(claudeOnly(accounts), "claude");
    expect(claude).toMatchObject({ spent: 0, models: [{ id: "opus" }] });
    expect(claude?.models[0]?.headroom).toEqual(headroom);
});

test("leaves out a model whose every account is at the cap, back when the soonest of them is", async () => {
    const accounts = { a: usage(weekly(100, { resetsAt: S + 9_000 })), b: usage(weekly(100, { resetsAt: S + 4_000 })) };
    expect(await rowOf(claudeOnly(accounts), "claude")).toMatchObject({ models: [], spent: 1, reopensAt: S + 4_000 });
});

// Codex once listed at 100% left minutes before every turn failed "You've hit your usage limit… try again at 3:38 PM":
// its usage endpoint kept reading room. The refusal the failed turn files is what the next listing believes, and a
// credential the proxy is routing around has no room to offer either.
test.each([
    ["refused until an instant still ahead", { at: T, resetsAt: S + 9_000 }, false, true],
    ["refused until an instant now past", { at: T - 4 * 3_600_000, resetsAt: S - 60 }, false, false],
    ["cooling", undefined, true, true],
    ["neither", undefined, false, false],
])("a provider reading room while %s", async (_what, refused: Pick<ProviderRefusal, "at" | "resetsAt"> | undefined, cooling, spent) => {
    const refusal = refused === undefined ? {} : { codex: [{ ...refused, kind: "limit", message: "You've hit your usage limit." } satisfies ProviderRefusal] };
    const account = { name: "codex-user.json", label: "user@example.com", usage: { groups: allowanceGroups([{ group: PLAN, periodSeconds: 18_000, label: "5h", utilization: 0 }]), measuredAt: Date.now() } };
    const composed = services({
        // SAFETY: an empty list satisfies every account row type the store's `list` could be typed to return.
        claudeStore: { list: async () => [] as never },
        config: withTranslator,
        providerRefusals: unstubbed<ProviderRefusalStore>("providerRefusals", { onFile: async () => refusal }),
        cliProxy: { ...codexConnectedProxy, accounts: async () => ({ codex: [{ ...account, ...(cooling ? { cooling: { until: S + 600 } } : {}) }], grok: [], kimi: [], gemini: [] }) },
    });
    const codex = await rowOf(composed, "codex");
    expect(codex?.spent).toBe(spent ? 1 : 0);
    expect(codex?.models.map((model) => model.headroom?.percentLeft)).toEqual(spent ? [] : [100]);
});

test("quotes the costlier active assignment when two short tasks outnumber one long one", async () => {
    const base = claudeOnly({ one: usage(window({ id: "plan:5h", periodSeconds: 18_000 })) });
    const composed = {
        ...base,
        providerCatalogs: {
            ...base.providerCatalogs,
            claude: { models: async () => ({ models: [{ id: "sonnet", label: "Sonnet" }, { id: "opus", label: "Opus" }], default: "sonnet" }) },
        },
        burnRates: {
            ...base.burnRates,
            ready: async () => {},
            tokensPerPoint: () => 1_000_000,
            modelPace: (_: string, model: string) => ({ tokensPerHour: 5_000_000, childHours: model === "opus" ? 1 : 0.25, opening: { hours: model === "opus" ? 1 : 0.25 } }),
        },
        runOuts: { read: async () => ({}), record: async () => {} },
    };
    const tasks = ["sonnet", "sonnet", "opus"];
    try {
        tasks.forEach((model, index) => {
            const id = `mixed-${index}`;
            beginPulse({ conversationId: id, turnId: id, provider: "claude", harness: "native", model, account: "one", startedAt: T });
        });
        const row = (await spawnableProviders(composed)).find((provider) => provider.id === "claude");
        expect(row?.budget).toContain("more opus children fit");
    } finally {
        tasks.forEach((_, index) => endPulse(`mixed-${index}`, `mixed-${index}`));
    }
});

// 2026-11-08: one provider's pools run out on their own clocks (Google's Claude and GPT pool, and its Gemini pool), and a
// rate quoted beside a model is the rate of the pool that model spends, never the provider's newest run-out of another.
test("quotes the run-out of the pool the listed model spends, not a newer one of another pool", async () => {
    const opus = window({ id: "plan:7d:opus", label: "Opus", periodSeconds: 604_800, gates: { models: ["opus"] }, utilization: 40 });
    const sonnet = window({ id: "plan:7d:sonnet", label: "Sonnet", periodSeconds: 604_800, gates: { models: ["sonnet"] }, utilization: 100 });
    const opusRanOut = { at: Date.now() - 5 * 3_600_000, pool: "Opus", kind: "plan:7d:opus", models: { opus: 4 } };
    const sonnetRanOut = { at: Date.now() - 60_000, pool: "Sonnet", kind: "plan:7d:sonnet", models: { sonnet: 2 } };
    const composed = services({
        // SAFETY: the listing reads only an account's id and label off the store's rows, as claudeOnly above relies on.
        claudeStore: { list: async () => [{ id: "one", label: "one" }] as never },
        accountUsage: {
            read: async () => ({ one: usage(opus, sonnet) }),
            record: async () => {},
            markUnread: async () => undefined,
            contradict: async () => undefined,
            clear: async () => {},
        },
        runOuts: { read: async () => ({ "claude:plan:7d:opus": opusRanOut, "claude:plan:7d:sonnet": sonnetRanOut }), record: async () => {} },
    });
    const claude = (await spawnableProviders(composed)).find((row) => row.id === "claude");
    expect(claude?.lastRunOut).toStrictEqual(opusRanOut);
});

/* 2026-12-25: Claude's accounts had no room for another claude-opus-5-6 child, Google's row opened with
   claude-opus-5-5-high at "100% left", and a parent put its subagent on the older Opus. */
describe("an older release of a model a connected provider serves newer", () => {
    const row = (id: string) => ({ id, label: id });
    const connected = (claude: readonly string[], gemini: readonly string[], claudeSpent = false) => {
        const base = services({
            // SAFETY: the listing reads only an account's id and label.
            claudeStore: { list: async () => [{ id: "work", label: "work" }] as never },
            accountUsage: {
                read: async () => ({ work: usage(window({ id: "plan:7d", label: "Weekly", periodSeconds: 604_800, gates: "all", utilization: claudeSpent ? 100 : 5 })) }),
                record: async () => {},
                markUnread: async () => undefined,
                contradict: async () => undefined,
                clear: async () => {},
            },
            config: withTranslator,
            cliProxy: {
                ...codexConnectedProxy,
                accounts: async () => ({ codex: [], grok: [], kimi: [], gemini: [{ name: "g.json", label: "g@example.com" }] }),
            },
        });
        const catalog = (ids: readonly string[]) => ({ models: async () => ({ models: ids.map(row), default: ids[0] ?? "" }) });
        return { ...base, providerCatalogs: { ...base.providerCatalogs, claude: catalog(claude), gemini: catalog(gemini) } };
    };
    const idsOf = (models: readonly { readonly id: string }[] | undefined) => models?.map((model) => model.id);

    it("is left off its own provider's row and another's, and counted there", async () => {
        const rows = await spawnableProviders(connected(["claude-sonnet-5-6", "claude-opus-5-6", "claude-opus-5-5"], ["claude-opus-5-5-high", "gemini-4-neon-xhigh"]));
        const claude = rows.find((each) => each.id === "claude");
        const gemini = rows.find((each) => each.id === "gemini");
        expect(idsOf(claude?.models)).toEqual(["claude-sonnet-5-6", "claude-opus-5-6"]);
        expect(idsOf(claude?.older)).toEqual(["claude-opus-5-5"]);
        expect(idsOf(gemini?.models)).toEqual(["gemini-4-neon-xhigh"]);
        expect(idsOf(gemini?.older)).toEqual(["claude-opus-5-5-high"]);

        const text = spawnCatalogText(rows);
        expect(text).not.toContain("opus-5-5");
        expect(text).toContain("; 1 older release not listed (`agents providers --all`)");
        // Named on request, for a person comparing releases, and never refused.
        expect(spawnCatalogText(rows, Date.now(), { all: true })).toContain("; older releases: claude-opus-5-5-high (");
        expect(spawnBlocked(rows, { provider: "gemini", model: "claude-opus-5-5-high" })).toBeUndefined();
    });

    it("stays left out while the newer one is out of allowance: a child on that waits for room", async () => {
        const rows = await spawnableProviders(connected(["claude-opus-5-6"], ["claude-opus-5-5-high", "gemini-4-neon-xhigh"], true));
        expect(rows.find((each) => each.id === "claude")?.models).toEqual([]);
        expect(idsOf(rows.find((each) => each.id === "gemini")?.models)).toEqual(["gemini-4-neon-xhigh"]);
    });

    it("is offered where nothing connected serves a newer one", async () => {
        const rows = await spawnableProviders(connected(["claude-sonnet-5-6"], ["claude-opus-5-5-high", "gemini-4-neon-xhigh"]));
        const gemini = rows.find((each) => each.id === "gemini");
        expect(idsOf(gemini?.models)).toEqual(["claude-opus-5-5-high", "gemini-4-neon-xhigh"]);
        expect(gemini).not.toHaveProperty("older");
    });
});

/* Nothing validated a spawn against this listing before: a provider whose plan refused every turn still read "not
   metered", and five children went onto a spent Cursor model in 32 seconds (2026-10-11). */
test("a spawn on a model the records call spent is refused, naming where it can go; one nothing measured goes", () => {
    const composer = { id: "composer-2.5", label: "Composer 2.5" };
    const providers = [
        { id: "cursor" as const, label: "Cursor", models: [composer], spent: 1, spentModels: [{ id: "opus", label: "Opus" }] },
        { id: "claude" as const, label: "Claude", models: [{ id: "opus", label: "Opus" }], spent: 0, spentModels: [] },
    ];
    const blocked = spawnBlocked(providers, { provider: "cursor", model: "opus" });
    expect(blocked).toContain("composer-2.5");
    expect(blocked).toContain("claude");
    expect(spawnBlocked(providers, { provider: "cursor", model: composer.id })).toBeUndefined();
    // A model the catalog never listed, or a provider nothing describes, is for the provider to refuse.
    expect(spawnBlocked(providers, { provider: "cursor", model: "muse-spark-1.3" })).toBeUndefined();
    expect(spawnBlocked([], { provider: "cursor", model: "opus" })).toBeUndefined();
});

// Cursor alone publishes 45 unmetered models, ~700 tokens of no information read before every fan-out.
test("the listing cuts a long unmetered row, never a figure in it", () => {
    const many = Array.from({ length: 45 }, (_, index) => ({ id: `model-${index}`, label: `Model ${index}` }));
    const rows = [{ id: "cursor" as const, label: "Cursor", models: [...many, { id: "measured", label: "Measured", headroom: { percentLeft: 40 } }], spent: 0 }];
    expect(spawnCatalogText(rows)).toContain("measured (40% left)");
    expect(spawnCatalogText(rows)).not.toContain("model-44");
    expect(spawnCatalogText(rows, Date.now(), { all: true })).toContain("model-44");
});
