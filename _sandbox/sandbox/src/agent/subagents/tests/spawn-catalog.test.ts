import type { AccountUsage, ProviderRefusal, UsageWindow } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { codexConnectedProxy, services, withTranslator } from "../../../harness/route-services.testing.js";
import { spawnBlocked, spawnableProviders, spawnCatalogText } from "../spawn-catalog.js";
import { beginPulse, endPulse } from "../../run/turn/turn-pulse.js";
import { unstubbed } from "@intentic/testing";
import type { ProviderRefusalStore } from "../../../usage/provider-refusals.js";

// Pins the three account states this listing must tell apart: measured with room, measured and full (excluded, but
// keeps the reopen instant), and unmeasured (listed, since no reading isn't no allowance).

const PLAN = { id: PLAN_GROUP, gates: "all" } as const;
const window = (over: Partial<UsageWindow> & Pick<UsageWindow, "id">): UsageWindow => ({ utilization: 10, gates: "all", ...over });
// The suite's clock: a minute before the real one the listing judges at (Date.now()), so a reading taken at T + n is still
// current and a reset at T's second + n is still ahead.
const T = Date.now() - 60_000;
const usage = (...windows: UsageWindow[]): AccountUsage => ({ groups: windows.length === 0 ? [] : [{ ...PLAN, windows }], measuredAt: T + 1_000 });

// Claude connected with two accounts and nothing else; testProviderCatalogs answers for every provider, so readiness
// alone decides which rows appear.
const claudeOnly = (accounts: Record<string, AccountUsage>) =>
    services({
        claudeStore: { list: async () => Object.keys(accounts).map((id) => ({ id, label: id })) as never },
        accountUsage: { read: async () => accounts, record: async () => {}, markUnread: async () => undefined, contradict: async () => undefined, clear: async () => {} },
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
            modelPace: (_: string, model: string) => ({ tokensPerHour: 5_000_000, childHours: model === "opus" ? 1 : 0.25 }),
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

test("reports the most headroom any one account has, and names only a pool the plan scopes", async () => {
    const spent = { id: "plan:7d", label: "Weekly", periodSeconds: 604_800, gates: "all" } as const;
    const rows = await spawnableProviders(
        claudeOnly({
            tired: usage(window({ ...spent, utilization: 91 })),
            fresh: usage(window({ ...spent, utilization: 40 })),
        }),
    );
    const claude = rows.find((row) => row.id === "claude");
    // The best account answers: one with room is enough to run the turn.
    // Says whose figure it is and when it was read, since the two accounts read very differently.
    expect(claude?.models[0]?.headroom).toEqual({ percentLeft: 60, account: "fresh", readAt: T + 1_000 });
    expect(claude?.spent).toBe(0);
});

// 2026-10-17: Gemini read "83% left" off one of three ready accounts while 22 others were benched for a week.
test("says how many accounts can serve beside the best one's figure, once any cannot, and when the next is back", async () => {
    const weekly = { id: "plan:7d", label: "Weekly", periodSeconds: 604_800, gates: "all" } as const;
    const nowS = Math.floor(Date.now() / 1000);
    const rows = await spawnableProviders(
        claudeOnly({
            fresh: usage(window({ ...weekly, utilization: 17 })),
            spent: usage(window({ ...weekly, utilization: 100, resetsAt: nowS + 7 * 86_400 })),
        }),
    );
    const claude = rows.find((row) => row.id === "claude");
    expect(claude?.models[0]?.headroom?.fleet).toEqual({ ready: 1, total: 2, backAt: nowS + 7 * 86_400 });
    expect(spawnCatalogText(claude === undefined ? [] : [claude])).toContain("; 1 of 2 accounts ready, the next back in about 7 days");
});

test("names a pool the plan meters separately, so the number says which allowance it is about", async () => {
    const rows = await spawnableProviders(
        claudeOnly({ one: usage(window({ id: "plan:7d:opus", label: "Opus", periodSeconds: 604_800, gates: { models: ["opus"] }, utilization: 25 })) }),
    );
    expect(rows.find((row) => row.id === "claude")?.models[0]?.headroom).toEqual({ percentLeft: 75, pool: "Opus", account: "one", readAt: T + 1_000 });
});

// 2026-12-05: "weekly 26% left (Fable 100% left)" read as a second, untouched pool, and nine children moved to Fable.
test("leaves out a model's own slice that has more room than the allowance it sits inside", async () => {
    const rows = await spawnableProviders(
        claudeOnly({
            one: usage(
                window({ id: "plan:7d", label: "Weekly", periodSeconds: 604_800, gates: "all", utilization: 74 }),
                window({ id: "plan:7d:opus", label: "Opus", periodSeconds: 604_800, gates: { models: ["opus"] }, utilization: 0 }),
            ),
        }),
    );
    const claude = rows.find((row) => row.id === "claude");
    expect(claude?.models[0]?.headroom).toEqual({ percentLeft: 26, account: "one", readAt: T + 1_000 });
    expect(spawnCatalogText(claude === undefined ? [] : [claude])).not.toContain("Opus 100%");
});

test("leaves out a model whose every account is at the cap, and keeps when it comes back", async () => {
    const full = { id: "plan:7d", label: "Weekly", periodSeconds: 604_800, gates: "all" } as const;
    const rows = await spawnableProviders(
        claudeOnly({
            a: usage(window({ ...full, utilization: 100, resetsAt: Math.floor(T / 1000) + 9_000 })),
            b: usage(window({ ...full, utilization: 100, resetsAt: Math.floor(T / 1000) + 4_000 })),
        }),
    );
    const claude = rows.find((row) => row.id === "claude");
    expect(claude?.models).toEqual([]);
    expect(claude?.spent).toBe(1);
    // The soonest reopen wins, since any one pool reopening makes the provider spendable again.
    expect(claude?.reopensAt).toBe(Math.floor(T / 1000) + 4_000);
});

test("lists a model nothing measures rather than dropping it: no reading is not no allowance", async () => {
    // An account on file with no windows at all is the unmeasured case; it must not read as spent.
    const rows = await spawnableProviders(claudeOnly({ never_polled: usage() }));
    const claude = rows.find((row) => row.id === "claude");
    expect(claude?.models).toEqual([{ id: "opus", label: "Opus" }]);
    expect(claude?.spent).toBe(0);
});

// A cooling credential is being routed around right now, whatever its quota reading says, so its headroom must not be
// advertised.
test("does not count an account the proxy is routing around", async () => {
    const roomy = usage(window({ id: "plan:7d", label: "Weekly", periodSeconds: 604_800, gates: "all", utilization: 5 }));
    const composed = services({
        claudeStore: { list: async () => [] as never },
        // Codex authenticates through the translator, so a configured one is needed before the row appears at all.
        config: withTranslator,
        cliProxy: {
            ...codexConnectedProxy,
            accounts: async () => ({
                // Benched until a retry instant still ahead: one already past has lifted, and the reading speaks again.
                codex: [{ name: "codex-user.json", label: "user@example.com", usage: roomy, cooling: { until: Math.floor(Date.now() / 1000) + 600 } }],
                grok: [],
                kimi: [],
                gemini: [],
            }),
        },
    });
    const codex = (await spawnableProviders(composed)).find((row) => row.id === "codex");
    // Cooling counts as spent: the model drops from the listing rather than showing 95% left.
    expect(codex?.models).toEqual([]);
    expect(codex?.spent).toBe(1);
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

test("says nothing is connected as a sentence, rather than as an empty listing", () => {
    expect(spawnCatalogText([])).toMatch(/No AI provider is connected/);
});

test("renders each of the three states in its own words", () => {
    const text = spawnCatalogText(
        [
            { id: "claude", label: "Claude", models: [{ id: "opus", label: "Opus", headroom: { percentLeft: 60, pool: "Weekly" } }], spent: 0 },
            { id: "cursor", label: "Cursor", models: [{ id: "auto", label: "Auto" }], spent: 0 },
            { id: "codex", label: "Codex", models: [], spent: 2, reopensAt: Math.floor(Date.now() / 1000) + 3 * 3_600 },
        ],
        Date.now(),
    );
    expect(text).toContain("claude: opus (Weekly 60% left)");
    // Unmetered is said as itself: Cursor publishes no quota, and inventing a number would be a lie.
    expect(text).toContain("cursor: auto (not metered)");
    expect(text).toContain("codex: every model is out of allowance, renews in about 3h");
});

// 2026-12-13: paid credits behind a spent plan are named, never offered as room: spending them is the owner's choice.
test("names the accounts holding paid credits beside a spent provider, without offering them", () => {
    const codex = { id: "codex" as const, label: "Codex", models: [], spent: 1, spentModels: [{ id: "gpt-5.5", label: "GPT-5.5" }], paidCredits: ["team@example.com"] };
    expect(spawnCatalogText([codex], Date.now())).toBe(
        "codex: every model is out of allowance (team@example.com holds paid credits past the plan; they are not spent unless the owner chooses to)",
    );
    expect(spawnBlocked([codex], { provider: "codex", model: "gpt-5.5" })).toContain(
        "refused before doing any work (team@example.com holds paid credits past the plan; they are not spent unless the owner chooses to).",
    );
    expect(spawnCatalogText([{ ...codex, paidCredits: ["a", "b"] }], Date.now())).toContain("(a, b hold paid credits");
});

// The harness values a spawn may name, said only where there is a choice of loop.
test("names a provider's loops where it offers more than one", () => {
    const text = spawnCatalogText([
        { id: "codex", label: "Codex", models: [{ id: "gpt-5.5", label: "GPT-5.5" }], spent: 0, loops: ["codex", "claude-code"] },
        { id: "claude", label: "Claude", models: [{ id: "opus", label: "Opus" }], spent: 0, loops: ["claude-code"] },
    ]);
    expect(text).toBe("codex: gpt-5.5 (not metered); harness: codex (default), claude-code\nclaude: opus (not metered)");
});

// Which provider makes pictures, and on which loop: a child spawned to draw is spawned there.
test("marks the provider whose models draw images, on the loop they draw on", () => {
    const text = spawnCatalogText([
        { id: "codex", label: "Codex", models: [{ id: "gpt-5.5", label: "GPT-5.5" }], spent: 0, loops: ["codex", "claude-code"], draws: "codex" },
        { id: "claude", label: "Claude", models: [{ id: "opus", label: "Opus" }], spent: 0, loops: ["claude-code"] },
    ]);
    expect(text).toBe("codex: gpt-5.5 (not metered); harness: codex (default), claude-code; draws images (harness codex)\nclaude: opus (not metered)");
});

// Codex once listed at 100% left minutes before every turn failed "You've hit your usage limit… try again at 3:38 PM":
// its usage endpoint kept reading room. The refusal the failed turn files is what the next listing believes.
describe("a provider's refusal, read in the very next listing", () => {
    const NOW_S = Math.floor(Date.now() / 1000);
    const roomy = (measuredAt: number): AccountUsage => ({
        groups: allowanceGroups([{ group: PLAN, periodSeconds: 18_000, label: "5h", utilization: 0 }]),
        measuredAt,
    });
    const codexWith = (refusal: ProviderRefusal | undefined, measuredAt = Date.now()) =>
        services({
            // SAFETY: an empty list satisfies every account row type the store's `list` could be typed to return.
            claudeStore: { list: async () => [] as never },
            config: withTranslator,
            providerRefusals: unstubbed<ProviderRefusalStore>("providerRefusals", { onFile: async () => (refusal === undefined ? {} : { codex: [refusal] }) }),
            cliProxy: {
                ...codexConnectedProxy,
                accounts: async () => ({
                    codex: [{ name: "codex-user.json", label: "user@example.com", usage: roomy(measuredAt) }],
                    grok: [],
                    kimi: [],
                    gemini: [],
                }),
            },
        });

    it("lists a provider whose plan just refused as spent until the instant it named, over a reading of room", async () => {
        const refusal: ProviderRefusal = { at: Date.now() - 60_000, kind: "limit", message: "You've hit your usage limit.", resetsAt: NOW_S + 3 * 3_600 };
        // Even a reading taken after the refusal, still showing 0% used, does not answer the provider's own words.
        const codex = (await spawnableProviders(codexWith(refusal))).find((row) => row.id === "codex");
        expect(codex?.models).toEqual([]);
        expect(codex?.spent).toBe(1);
        expect(codex?.reopensAt).toBe(NOW_S + 3 * 3_600);
        expect(spawnCatalogText(codex === undefined ? [] : [codex])).toBe("codex: every model is out of allowance, renews in about 3h");
    });

    // Another of the owner's sandboxes on the same account met it (agent/providers/accounts/pool-signals.ts): out here too, and said so.
    it("lists an account another sandbox ran out on as spent, saying where it was seen", async () => {
        const heard: ProviderRefusal = {
            at: Date.now() - 10 * 60_000,
            kind: "limit",
            message: "This account's allowance ran out in another sandbox signed in to it.",
            account: "codex-user.json",
            resetsAt: NOW_S + 3 * 3_600,
            source: "another-sandbox",
        };
        const codex = (await spawnableProviders(codexWith(heard))).find((row) => row.id === "codex");
        expect(codex?.models).toEqual([]);
        expect(spawnCatalogText(codex === undefined ? [] : [codex])).toBe(
            "codex: every model is out of allowance, renews in about 3h; ran out in another sandbox on the same account 10 min ago",
        );
    });

    it("lets the provider back once the instant it named has passed", async () => {
        const refusal: ProviderRefusal = { at: Date.now() - 4 * 3_600_000, kind: "limit", message: "You've hit your usage limit.", resetsAt: NOW_S - 60 };
        const codex = (await spawnableProviders(codexWith(refusal))).find((row) => row.id === "codex");
        expect(codex?.models[0]?.headroom).toMatchObject({ percentLeft: 100, account: "user@example.com" });
        expect(codex?.spent).toBe(0);
    });

    it("lists as before with no refusal on file", async () => {
        const codex = (await spawnableProviders(codexWith(undefined))).find((row) => row.id === "codex");
        expect(codex?.models[0]?.headroom).toMatchObject({ percentLeft: 100, account: "user@example.com" });
    });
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

    it("says why a row has nothing to offer when all it has is older", () => {
        const text = spawnCatalogText([{ id: "cursor", label: "Cursor", models: [], older: [row("claude-opus-5-5")], spent: 0 }]);
        expect(text).toBe("cursor: only older releases of models another connected provider serves; 1 older release not listed (`agents providers --all`)");
    });
});

// Claude once sat at "17% left" for hours on a reading that could no longer be re-read.
describe("whose figure it is, and how old", () => {
    const weekly = (utilization: number) => window({ id: "plan:7d", label: "Weekly", periodSeconds: 604_800, gates: "all", utilization });

    it("quotes a reading that can still be re-read over a roomier one that cannot", async () => {
        const rows = await spawnableProviders(
            claudeOnly({
                stuck: { ...usage(weekly(10)), measuredAt: T + 1_000, unread: { since: T + 2_000, reason: "Verify your account to continue." } },
                live: { ...usage(weekly(83)), measuredAt: T + 5_000 },
            }),
        );
        expect(rows.find((row) => row.id === "claude")?.models[0]?.headroom).toEqual({ percentLeft: 17, account: "live", readAt: T + 5_000 });
    });

    it("marks a stale figure stale, with how long re-reading it has failed, when it is all there is", async () => {
        const rows = await spawnableProviders(
            claudeOnly({ stuck: { ...usage(weekly(83)), measuredAt: T + 1_000, unread: { since: T + 2_000, reason: "Verify your account to continue." } } }),
        );
        expect(rows.find((row) => row.id === "claude")?.models[0]?.headroom).toEqual({
            percentLeft: 17,
            account: "stuck",
            readAt: T + 1_000,
            stale: { since: T + 2_000, reason: "Verify your account to continue." },
        });
    });

    it("says whose figure it is and how old its reading is, and a stale one as stale", () => {
        const now = Date.UTC(2026, 8, 27, 12, 0);
        const text = spawnCatalogText(
            [
                {
                    id: "claude",
                    label: "Claude",
                    models: [
                        { id: "opus", label: "Opus", headroom: { percentLeft: 17, account: "work@example.com", readAt: now - 3 * 3_600_000 } },
                        {
                            id: "sonnet",
                            label: "Sonnet",
                            headroom: {
                                percentLeft: 17,
                                account: "home@example.com",
                                readAt: now - 5 * 3_600_000,
                                stale: { since: now - 4 * 3_600_000, reason: "Verify your account to continue." },
                            },
                        },
                    ],
                    spent: 0,
                },
            ],
            now,
        );
        // A figure on show carries the note that every child started together spends the same one.
        expect(text.split("\n")[0]).toBe(
            "claude: opus (17% left on work@example.com, read 3h ago), sonnet (17% left on home@example.com, read 5h ago, STALE: re-reading it has failed since 4h ago (Verify your account to continue.))",
        );
    });
});

/* Nothing validated a spawn against this listing before: a provider whose plan refused every turn still read "not
   metered", and five children went onto a spent Cursor model in 32 seconds (2026-10-11). The refusal below is what
   makes the listing's own words true. */
describe("a spawn the listing already knows would be refused", () => {
    const cursorWith = (spentModels: readonly { id: string; label: string; reopensAt?: number }[], models: readonly { id: string; label: string }[]) => [
        { id: "cursor" as const, label: "Cursor", models: [...models], spent: spentModels.length, spentModels: [...spentModels] },
        { id: "claude" as const, label: "Claude", models: [{ id: "claude-opus-5-5", label: "Opus" }], spent: 0, spentModels: [] },
    ];

    it("refuses a model the records call spent, naming where the task can go instead", () => {
        const blocked = spawnBlocked(cursorWith([{ id: "claude-opus-5-5", label: "Opus" }], [{ id: "composer-2.5", label: "Composer 2.5" }]), {
            provider: "cursor",
            model: "claude-opus-5-5",
        });

        expect(blocked).toContain("cursor/claude-opus-5-5 is out of allowance");
        // Both ways on, so the retry is one call and not a wait, a failure and a re-spawn.
        expect(blocked).toContain("With room on cursor right now: composer-2.5.");
        expect(blocked).toContain("Other providers with room: claude.");
    });

    // The whole point of the listing is that a plan publishing nothing is listed, not grounded: an unmeasured model may
    // well answer, and refusing it would stop every Cursor and Devin spawn this sandbox can make.
    it("lets an unmeasured model through, since no reading is not no allowance", () => {
        const providers = cursorWith([], [{ id: "composer-2.5", label: "Composer 2.5" }]);

        expect(spawnBlocked(providers, { provider: "cursor", model: "composer-2.5" })).toBeUndefined();
        // A model the catalog never listed either: it is for the provider to refuse, not for this to guess at.
        expect(spawnBlocked(providers, { provider: "cursor", model: "muse-spark-1.3" })).toBeUndefined();
    });

    it("lets a provider nothing on file describes through", () => {
        expect(spawnBlocked([], { provider: "cursor", model: "claude-opus-5-5" })).toBeUndefined();
    });
});

/* Cursor alone publishes 45 models, every one of them reading "(not metered)": ~700 tokens of no information, read
   before every fan-out. */
describe("a provider that meters nothing", () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `model-${String(index)}`, label: `Model ${String(index)}` }));

    it("names the first few and counts the rest, rather than printing all of them", () => {
        const text = spawnCatalogText([{ id: "cursor", label: "Cursor", models: many(45), spent: 0 }]);

        // One "(not metered)" for the eight named, not eight of them.
        expect(text).toBe("cursor: model-0, model-1, model-2, model-3, model-4, model-5, model-6, model-7 (not metered), and 37 more not metered (`agents providers --all`)");
    });

    it("names every one of them when asked", () => {
        const text = spawnCatalogText([{ id: "cursor", label: "Cursor", models: many(45), spent: 0 }], Date.now(), { all: true });

        expect(text).toContain("model-44 (not metered)");
        expect(text).not.toContain("more not metered");
    });

    // A metered figure is never dropped for an unmetered one: the number is the reason the listing is read.
    it("keeps every metered figure whatever the cap", () => {
        const metered = { id: "measured", label: "Measured", headroom: { percentLeft: 40 } };
        const text = spawnCatalogText([{ id: "cursor", label: "Cursor", models: [...many(20), metered], spent: 0 }]);

        expect(text).toContain("measured (40% left)");
    });
});

// Thirteen Claude children were once started against an account reading "96% left" and all hit the wall together: the
// figure was true and said nothing about spending it thirteen times over.
describe("one account's figure, spent by every child at once", () => {
    it("says that subagents started together spend together, and what the sandbox does about it", () => {
        const text = spawnCatalogText([
            { id: "claude", label: "Claude", models: [{ id: "opus", label: "Opus", headroom: { percentLeft: 96 } }], spent: 0 },
        ]);

        expect(text).toContain("subagents started together spend together");
        expect(text).toContain("waits as pending and starts by itself");
    });

    // Ten children went onto one account reading 84% left after the listing printed the figure and said N children spend
    // it N times as fast (2026-10-20): the planner's own count is said instead, beside the figure.
    it("carries the planner's budget line beside the provider's figures", () => {
        const text = spawnCatalogText([
            {
                id: "claude",
                label: "Claude",
                models: [{ id: "opus", label: "Opus", headroom: { percentLeft: 84 } }],
                spent: 0,
                budget: "budget: radarsu five-hour 84% left (2 agents on it now); about 9 more opus children fit now",
            },
        ]);
        expect(text).toContain("; budget: radarsu five-hour 84% left (2 agents on it now); about 9 more opus children fit now");
    });

    // Kimi's last reading was four days old and its only window had closed: listed as "not metered", it was fanned out
    // onto four at once (2026-12-14). Read once, it is metered, and the listing says when it was last read.
    it("says a model whose last reading has closed is metered and when it was read", () => {
        const now = Date.UTC(2026, 11, 14, 0, 22);
        const text = spawnCatalogText([{ id: "kimi", label: "Kimi", models: [{ id: "kimi-k3", label: "Kimi K3", lastReadAt: now - 4 * 86_400_000 }], spent: 0 }], now);
        expect(text).toContain("kimi: kimi-k3 (metered, last read 4 days ago)");
        expect(text).toContain("the first child goes alone and the rest wait as pending until a reading shows what it spent");
    });

    // With nothing metered there is no figure to misread, and the sentence would be noise on the listing read most.
    it("says nothing of the sort where no figure is on show", () => {
        const text = spawnCatalogText([{ id: "cursor", label: "Cursor", models: [{ id: "auto", label: "Auto" }], spent: 0 }]);

        expect(text).toBe("cursor: auto (not metered)");
    });
});

/* Codex read "84% left" at 17:00 on 2026-10-13, and it was true: the weekly pool had 84% left and the five-hour window
   had just reset. Four Sol subagents started on it spent that whole window in about fifty minutes of work, as five had
   spent the window before it in twenty-one. The listing said neither which pool the figure was, nor how fast agents
   had spent one, nor how many were already on it. */
describe("what a fan-out needs beside the figure", () => {
    const NOW = Date.UTC(2026, 9, 13, 17, 0);
    const codexAccount = (reading: AccountUsage) =>
        services({
            // SAFETY: an empty list satisfies every account row type the store's `list` could be typed to return.
            claudeStore: { list: async () => [] as never },
            config: withTranslator,
            cliProxy: {
                ...codexConnectedProxy,
                accounts: async () => ({ codex: [{ name: "codex-team.json", label: "radarsu@gmail.com", usage: reading }], grok: [], kimi: [], gemini: [] }),
            },
        });

    it("names the pool a figure is about whenever the account has another, and says what that one has left", async () => {
        const rows = await spawnableProviders(
            codexAccount({
                groups: allowanceGroups([
                    { group: PLAN, periodSeconds: 18_000, utilization: 0 },
                    { group: PLAN, periodSeconds: 604_800, utilization: 16 },
                ]),
                measuredAt: Date.now(),
            }),
        );
        const headroom = rows.find((row) => row.id === "codex")?.models[0]?.headroom;
        expect(headroom).toMatchObject({ percentLeft: 84, pool: "weekly", others: [{ pool: "five-hour", percentLeft: 100 }] });
    });

    it("says it once for every model that shares it, with the agents already on it and when it last ran out", () => {
        const text = spawnCatalogText(
            [
                {
                    id: "codex",
                    label: "Codex",
                    models: ["gpt-6.1-sol", "gpt-6-sol"].map((id) => ({
                        id,
                        label: id,
                        headroom: { percentLeft: 84, pool: "weekly", others: [{ pool: "five-hour", percentLeft: 100 }], account: "radarsu@gmail.com", readAt: NOW },
                    })),
                    spent: 0,
                    running: { "gpt-6.1-sol": 1 },
                    lastRunOut: {
                        at: NOW - 5 * 3_600_000,
                        pool: "five-hour",
                        openedAt: NOW - 5 * 3_600_000 - 21 * 60_000,
                        models: { "gpt-6-sol": 5 },
                    },
                },
            ],
            NOW,
        );
        expect(text.split("\n")[0]).toBe(
            "codex: gpt-6.1-sol, gpt-6-sol (weekly 84% left on radarsu@gmail.com (five-hour 100% left), read just now); " +
                "1 agent of this sandbox running on it now (gpt-6.1-sol); " +
                "last ran out 5h ago, 21 min into its five-hour window, with 5 agents of this sandbox on it (gpt-6-sol ×5)",
        );
    });

    it("keeps saying when it ran out while every model is out of allowance", () => {
        const text = spawnCatalogText(
            [{ id: "codex", label: "Codex", models: [], spent: 8, reopensAt: Math.floor(NOW / 1000) + 4 * 3_600, lastRunOut: { at: NOW - 60_000, models: { "gpt-6.1-sol": 3, "gpt-6-sol": 1 } } }],
            NOW,
        );
        expect(text).toBe("codex: every model is out of allowance, renews in about 4h; last ran out just now, with 4 agents of this sandbox on it (gpt-6.1-sol ×3, gpt-6-sol)");
    });
});
