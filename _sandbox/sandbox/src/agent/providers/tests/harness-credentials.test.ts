import { MINTED_PROVIDERS, mintedVariant, mintedVariants } from "@intentic/sandbox-contract/models/provider-specs";
import { loopsOf, PROVIDER_ACCESS, PROVIDER_VENDOR, TRIAL_PROVIDER } from "@intentic/sandbox-contract/models/agent-catalog";
import type { ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import type { Services } from "../../../composition.js";
import type { SeatRefusal } from "../claude/claude-seats.js";
import { services, withTranslator } from "../../../harness/route-services.testing.js";
import { testConfig } from "../../../env.config.testing.js";
import type { HarnessCredential } from "../agent-request.js";
import { cliModelOf, harnessCredentialOf, harnessEnv, resolveHarnessCredentials } from "../harness-credentials.js";

// A routed turn's translator serves exactly one model; every other name the harness might resolve (a subagent tier,
// Task's default) must collapse onto it or come back 502.

test("a routed endpoint collapses every model tier onto the endpoint's own model", () => {
    const env = harnessEnv({ kind: "routed", baseUrl: "http://127.0.0.1:8788", authToken: "local" }, { model: "gpt-5.6-sol" });
    expect(env["ANTHROPIC_BASE_URL"]).toBe("http://127.0.0.1:8788");
    expect(env["ANTHROPIC_AUTH_TOKEN"]).toBe("local");
    // The alias table the CLI resolves subagent + tier requests through.
    expect(env["ANTHROPIC_DEFAULT_OPUS_MODEL"]).toBe("gpt-5.6-sol");
    expect(env["ANTHROPIC_DEFAULT_SONNET_MODEL"]).toBe("gpt-5.6-sol");
    expect(env["ANTHROPIC_DEFAULT_HAIKU_MODEL"]).toBe("gpt-5.6-sol");
    expect(env["ANTHROPIC_SMALL_FAST_MODEL"]).toBe("gpt-5.6-sol");
    expect(env["CLAUDE_CODE_SUBAGENT_MODEL"]).toBe("gpt-5.6-sol");
    // The withholding rule: a subscription token never travels to a foreign endpoint.
    expect(env["CLAUDE_CODE_OAUTH_TOKEN"]).toBeUndefined();
});

// Z.ai's own guide for Claude Code (docs.z.ai/devpack/tool/claude), on both its hosts.
describe.each((mintedVariants("zai") ?? []).map((variant) => ({ variant })))("Claude Code on $variant.id", ({ variant }) => {
    const credential = { kind: "routed", baseUrl: variant.anthropicBase ?? "", authToken: "zai-key" } as const;

    test("a 1M model is asked for by the guide's name, with its window and settings", () => {
        expect(cliModelOf(credential, "glm-5.4")).toBe("glm-5.4[1m]");
        expect(harnessEnv(credential, { model: "glm-5.4" })).toMatchObject({
            ANTHROPIC_DEFAULT_OPUS_MODEL: "glm-5.4[1m]",
            ANTHROPIC_DEFAULT_HAIKU_MODEL: "glm-5.4[1m]",
            CLAUDE_CODE_SUBAGENT_MODEL: "glm-5.4[1m]",
            CLAUDE_CODE_AUTO_COMPACT_WINDOW: "1000000",
            CLAUDE_CODE_MAX_CONTEXT_TOKENS: "1000000",
            CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: "0",
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            DISABLE_TELEMETRY: "1",
            API_TIMEOUT_MS: "3000000",
        });
    });

    test("a smaller model keeps its name and is held to its own window", () => {
        expect(cliModelOf(credential, "glm-4.7")).toBe("glm-4.7");
        const env = harnessEnv(credential, { model: "glm-4.7" });
        expect(env).toMatchObject({ ANTHROPIC_DEFAULT_OPUS_MODEL: "glm-4.7", CLAUDE_CODE_MAX_CONTEXT_TOKENS: "200000" });
        expect(env["CLAUDE_CODE_AUTO_COMPACT_WINDOW"]).toBeUndefined();
    });

    test("a model whose window nobody published is left to the CLI", () => {
        expect(cliModelOf(credential, "glm-9")).toBe("glm-9");
        expect(harnessEnv(credential, { model: "glm-9" })["CLAUDE_CODE_MAX_CONTEXT_TOKENS"]).toBeUndefined();
    });
});

test("a GLM model on somebody else's server gets none of Z.ai's settings", () => {
    const credential = { kind: "routed", baseUrl: "http://127.0.0.1:8080", authToken: "local" } as const;
    expect(cliModelOf(credential, "glm-5.4")).toBe("glm-5.4");
    expect(harnessEnv(credential, { model: "glm-5.4" })["CLAUDE_CODE_MAX_CONTEXT_TOKENS"]).toBeUndefined();
});

test("a subscription's model runs in the window its plan gives, and in the CLI's own 1M at most", () => {
    const routed = { kind: "routed", baseUrl: "http://127.0.0.1:8788", authToken: "local" } as const;
    const windowOf = (contextWindow?: number) => {
        const env = harnessEnv({ ...routed, ...(contextWindow === undefined ? {} : { contextWindow }) }, { model: "kimi-k3.1-pro" });
        return [env["CLAUDE_CODE_MAX_CONTEXT_TOKENS"], env["CLAUDE_CODE_AUTO_COMPACT_WINDOW"]];
    };
    expect(windowOf(262_144)).toEqual(["262144", undefined]);
    expect(windowOf(2_000_000)).toEqual(["1000000", "1000000"]);
    expect(windowOf()).toEqual([undefined, undefined]);
    expect(harnessCredentialOf({ endpoint: { baseUrl: "http://t", authToken: "k", model: "m", contextWindow: 262_144 } })).toMatchObject({ contextWindow: 262_144 });
});

test("a native Claude turn keeps the real alias table: sonnet and opus are different models there", () => {
    const env = harnessEnv({ kind: "claude-oauth", token: "sk-oauth" }, { model: "claude-opus-5" });
    expect(env["CLAUDE_CODE_OAUTH_TOKEN"]).toBe("sk-oauth");
    expect(env["ANTHROPIC_BASE_URL"]).toBeUndefined();
    expect(env["ANTHROPIC_DEFAULT_SONNET_MODEL"]).toBeUndefined();
    expect(env["ANTHROPIC_DEFAULT_OPUS_MODEL"]).toBeUndefined();
    expect(env["CLAUDE_CODE_SUBAGENT_MODEL"]).toBeUndefined();
});

test("every harness TURN is told to ride out a provider outage rather than give up on it", () => {
    // Retry budget is about the provider being down, unrelated to which credential is in play; giving up here means
    // turn-resume.ts rebuilds from scratch at full context cost.
    const credentials: HarnessCredential[] = [
        { kind: "claude-oauth", token: "sk-oauth" },
        { kind: "routed", baseUrl: "http://127.0.0.1:8788", authToken: "local" },
        { kind: "container" },
    ];
    for (const credential of credentials) {
        expect(harnessEnv(credential)["CLAUDE_CODE_RETRY_WATCHDOG"]).toBe("1");
    }
});

// A child is a whole CLI session, which a subscription writes at the hour unless told otherwise; Claude Code writes its
// own subagents at five minutes, and nothing keeps a child's cache warm once it ends.
test("a spawned child's turn writes its prompt cache at five minutes; a conversation nobody spawned is left to the CLI", () => {
    const firstParty: HarnessCredential[] = [{ kind: "claude-oauth", token: "***" }, { kind: "container" }];
    for (const credential of firstParty) {
        expect(harnessEnv(credential, { spawned: true })["CLAUDE_CODE_PROMPT_CACHE_TTL"]).toBe("5m");
        expect(harnessEnv(credential, { spawned: false })["CLAUDE_CODE_PROMPT_CACHE_TTL"]).toBeUndefined();
        expect(harnessEnv(credential)["CLAUDE_CODE_PROMPT_CACHE_TTL"]).toBeUndefined();
    }
    // A routed endpoint's CLI already writes five minutes, and its vendor's cache is its own.
    const routed = harnessEnv({ kind: "routed", baseUrl: "http://127.0.0.1:8788", authToken: "local" }, { model: "gpt-5.6-sol", spawned: true });
    expect(routed["CLAUDE_CODE_PROMPT_CACHE_TTL"]).toBeUndefined();
});

// Retired on 2026-12-21: a job or a runner still naming it is refused before any model is called, never sent on.
test("the free trial resolves to no credential, only the refusal that it has ended", async () => {
    const result = await resolveHarnessCredentials(services({ config: withTranslator }), { agent: TRIAL_PROVIDER, model: "auto" });

    expect(result).toEqual({ ok: false, code: "trial-unavailable", message: "The free trial has ended. Connect your own AI plan in Sandbox ▸ Models to keep going." });
});

test("a HELPER is told the opposite, so a rung that will not answer is stepped over rather than waited out", () => {
    // The regression this pins: a one-shot inheriting the turn's watchdog ground through a refusing rung instead of
    // failing over to the next model in the chain.
    const credentials: HarnessCredential[] = [
        { kind: "claude-oauth", token: "sk-oauth" },
        { kind: "routed", baseUrl: "http://127.0.0.1:8788", authToken: "local" },
        { kind: "container" },
    ];
    for (const credential of credentials) {
        expect(harnessEnv(credential, { helper: true })["CLAUDE_CODE_RETRY_WATCHDOG"]).toBeUndefined();
    }
    // Everything else about a helper's environment is a turn's: only the patience differs.
    expect(harnessEnv({ kind: "claude-oauth", token: "sk-oauth" }, { helper: true })["CLAUDE_CODE_OAUTH_TOKEN"]).toBe("sk-oauth");
    expect(harnessEnv({ kind: "container" }, { helper: true })["IS_SANDBOX"]).toBe("1");
});

// Behind the privacy shield every credential kind sends to the gateway, which forwards where the credential would have
// gone: the subscription token travels as it did, only the address changes.
test("a shielded credential points every kind of harness at the gateway, keeping its own bearer", () => {
    const gateway = "http://127.0.0.1:8787/privacy/gateway/session";
    const oauth = harnessEnv({ kind: "claude-oauth", token: "sk-oauth", gateway });
    expect(oauth["ANTHROPIC_BASE_URL"]).toBe(gateway);
    expect(oauth["CLAUDE_CODE_OAUTH_TOKEN"]).toBe("sk-oauth");
    const routed = harnessEnv({ kind: "routed", baseUrl: "http://127.0.0.1:8788", authToken: "local", gateway }, { model: "gpt-5.6-sol" });
    expect(routed["ANTHROPIC_BASE_URL"]).toBe(gateway);
    expect(routed["ANTHROPIC_AUTH_TOKEN"]).toBe("local");
    expect(harnessEnv({ kind: "container", gateway })["ANTHROPIC_BASE_URL"]).toBe(gateway);
    expect(harnessEnv({ kind: "claude-oauth", token: "sk-oauth" })["ANTHROPIC_BASE_URL"]).toBeUndefined();
});

// Behind the shield's gateway the CLI's own reporting goes quiet: it carries excerpts past the gateway.
test("a gateway in front of the harness switches off the CLI's own reporting", () => {
    const shielded = harnessEnv({ kind: "container", gateway: "http://127.0.0.1:8787/privacy/gateway/session" });
    expect([shielded["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"], shielded["DISABLE_TELEMETRY"], shielded["DISABLE_ERROR_REPORTING"]]).toEqual([
        "1",
        "1",
        "1",
    ]);
    const direct = harnessEnv({ kind: "container" });
    expect([direct["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"], direct["DISABLE_TELEMETRY"], direct["DISABLE_ERROR_REPORTING"]]).toEqual([
        undefined,
        undefined,
        undefined,
    ]);
});

test("a custom endpoint with no resolved model pins nothing rather than an empty id", () => {
    const env = harnessEnv({ kind: "routed", baseUrl: "https://router.example", authToken: "local" });
    expect(env["ANTHROPIC_BASE_URL"]).toBe("https://router.example");
    expect(env["ANTHROPIC_DEFAULT_SONNET_MODEL"]).toBeUndefined();
    expect(env["CLAUDE_CODE_SUBAGENT_MODEL"]).toBeUndefined();
});

// Which account an unnamed turn lands on (a conversation's first turn on a provider, a one-off, an automation naming
// none), picked by headroom — which an entitlement refusal alone can defeat: an untouched, refused account has the
// best-looking meter and would win forever without this. Every later turn of a conversation arrives here already
// naming its account (routingFor), and is moved off a refused one before this (providers/accounts/blocked-account.ts).
// Both accounts were read at T, a minute before the real clock a credential is resolved at, so the readings are current.
const PLAN = { id: PLAN_GROUP, gates: "all" } as const;
const T = Date.now() - 60_000;
const twoAccounts = (refusal: ProviderRefusal | undefined, seats: Record<string, SeatRefusal> = {}): Services =>
    services({
        claudeStore: {
            // No refresh token ⇒ ensureFreshToken returns what's stored, so this resolves without a network round trip.
            read: async (id: string) => ({ id, label: id, connectedAt: 0, accessToken: `token-${id}` }),
            list: async () => [
                { id: "refused", label: "refused", connectedAt: 0 },
                { id: "working", label: "working", connectedAt: 1 },
            ],
        },
        claudeSeats: { read: async () => seats, refuse: async () => {}, clear: async () => {} },
        // The refused account looks untouched precisely BECAUSE it is refused: nothing it was handed ever ran.
        accountUsage: {
            read: async () => ({
                refused: { measuredAt: T, groups: allowanceGroups([{ group: PLAN, periodSeconds: 604_800, utilization: 3 }]) },
                working: { measuredAt: T, groups: allowanceGroups([{ group: PLAN, periodSeconds: 604_800, utilization: 74 }]) },
            }),
            record: async () => {},
            markUnread: async () => undefined,
            contradict: async () => undefined,
            clear: async () => {},
        },
        providerRefusals: {
            onFile: async () => (refusal === undefined ? {} : { claude: [refusal] }),
            offPlan: async () => [],
            record: async () => {},
            settle: async () => {},
            drop: async () => false,
            forgetOffPlan: async () => [],
            flapping: async () => new Set(),
            switchOffs: async () => ({}),
            everySwitchOff: async () => ({}),
            onChange: () => () => {},
        },
    });

const resolved = async (refusal: ProviderRefusal | undefined, account?: string, seats?: Record<string, SeatRefusal>) =>
    await resolveHarnessCredentials(twoAccounts(refusal, seats), { agent: "claude", ...(account !== undefined ? { account } : {}) });

test("an unnamed turn skips the account whose organization has refused it", async () => {
    const result = await resolved({ at: Date.now(), kind: "entitlement", message: "organization has disabled Claude Code", account: "refused" });
    expect(result.ok && result.credentials.account).toBe("working");
});

// 2026-11-17: on Claude's Ultra plan, which meters only weekly windows, an unnamed turn went on the account with the most
// weekly room, renewing six days out, while another's 40% reset unspent ten hours later. It goes where the planner places
// it: the first to renew of the accounts that carry it, with what already runs there counted.
test("an unnamed turn runs on the account whose allowance renews first", async () => {
    const S = Math.floor(Date.now() / 1000);
    const base = twoAccounts(undefined);
    const sandbox = services({
        claudeStore: base.claudeStore,
        claudeSeats: base.claudeSeats,
        providerRefusals: base.providerRefusals,
        accountUsage: {
            ...base.accountUsage,
            read: async () => ({
                refused: { measuredAt: Date.now(), groups: allowanceGroups([{ group: PLAN, periodSeconds: 604_800, utilization: 30, resetsAt: S + 144 * 3_600 }]) },
                working: { measuredAt: Date.now(), groups: allowanceGroups([{ group: PLAN, periodSeconds: 604_800, utilization: 60, resetsAt: S + 10 * 3_600 }]) },
            }),
        },
        burnRates: {
            ready: async () => {},
            tokensPerPoint: () => 9_300_000,
            modelPace: () => ({ tokensPerHour: 9_000_000, childHours: 1.5 }),
            reading: async () => {},
            turnEnded: async () => {},
        },
        runOuts: { read: async () => ({}), record: async () => {} },
    });
    const result = await resolveHarnessCredentials(sandbox, { agent: "claude", model: "claude-opus-5-5" });
    expect(result.ok && result.credentials.account).toBe("working");
});

// The refusal store keeps only one refusal per provider, so a later spent-allowance refusal on any account overwrites
// the entitlement one — but the durable seat record, not that hint, is what actually benches an account.
test("a benched seat stays benched after the provider's last refusal is some other account's", async () => {
    const seats = { refused: { at: Date.now(), reason: "organization has disabled Claude Code" } };
    const result = await resolved({ at: Date.now(), kind: "limit", message: "usage limit reached", account: "working" }, undefined, seats);
    expect(result.ok && result.credentials.account).toBe("working");
});

// With nothing left to fall back to, the benched account runs anyway: a turn that fails saying why beats falsely
// claiming no account is connected.
test("a sandbox whose every seat is refused still resolves a credential", async () => {
    const seats = {
        refused: { at: Date.now(), reason: "organization has disabled Claude Code" },
        working: { at: Date.now(), reason: "organization has disabled Claude Code" },
    };
    const result = await resolved(undefined, undefined, seats);
    expect(result.ok && result.credentials.account).toBe("refused");
});

test("a spent allowance reads its account as spent until a reading with room lands after it", async () => {
    // A polled reading freezes the moment a pool empties, so the refusal is the fresher fact; a later reading with room
    // contradicts it, which is how a window that has since reopened gets its account back.
    const standing = await resolved({ at: Date.now(), kind: "limit", message: "usage limit reached", account: "refused" });
    expect(standing.ok && standing.credentials.account).toBe("working");
    const answered = await resolved({ at: T - 1, kind: "limit", message: "usage limit reached", account: "refused" });
    expect(answered.ok && answered.credentials.account).toBe("refused");
});

test("a named account is the account that runs, refused or not", async () => {
    // Routing is decided before a credential is minted: a conversation's remembered account is moved off a refused one
    // where the turn is planned (blocked-account.ts), so the account named here is either one a person or an
    // automation chose for this turn, which runs and lets its refusal say why, or the ready one the turn was moved to.
    const result = await resolved(
        { at: Date.now(), kind: "entitlement", message: "organization has disabled Claude Code", account: "refused" },
        "refused",
    );
    expect(result.ok && result.credentials.account).toBe("refused");
});

// Decided off each provider's spec (its Claude Code harness is its own runtime), so the sentence each says stays its own.
test.each([
    ["gemini", "Gemini doesn't run under the Claude Code harness, Google refuses that loop. It runs on its own runtime instead."],
    ["cursor", "Cursor doesn't run under the Claude Code harness. It runs on its own runtime instead."],
] as const)("a %s turn has no Claude Code credential, and says why", async (agent, message) => {
    expect(await resolveHarnessCredentials(services({}), { agent })).toEqual({ ok: false, message });
});

// The account a conversation runs on is the one it names. A container that authenticates by itself holds some other
// identity, so falling to it when the named account is gone would move the conversation onto an account nobody chose.
describe("a turn naming a Claude account that can no longer serve it", () => {
    const withContainerToken = (): Services =>
        services({
            config: { ...testConfig, claudeCodeOauthToken: "container-token" },
            claudeStore: {
                read: async (id: string) => (id === "other" ? { id, label: id, connectedAt: 0, accessToken: "token-other" } : undefined),
                list: async () => [{ id: "other", label: "other", connectedAt: 0 }],
            },
        });

    test("refuses, even where the container has a credential of its own", async () => {
        expect(await resolveHarnessCredentials(withContainerToken(), { agent: "claude", account: "gone" })).toEqual({
            ok: false,
            message:
                "The Claude account this conversation runs on is no longer connected. Pick another account for it, or connect this one again, then send again.",
        });
    });

    test("an unnamed turn still lands on a connected account", async () => {
        const result = await resolveHarnessCredentials(withContainerToken(), { agent: "claude" });
        expect(result.ok && result.credentials.account).toBe("other");
    });
});

// The assertion the spec-table conformance tests can't make: a wrong entitlement or a doubled version segment in a base
// URL is type-correct and passes every table walk without ever reaching a model.
// The providers whose minted key may be spent under Claude Code at all.
const ON_CLAUDE_CODE = MINTED_PROVIDERS.filter((provider) => loopsOf(provider).includes("claude-code"));

test("Meta's key is never handed to the Claude Code loop, connected or not", async () => {
    const sandbox = services({});
    await sandbox.minted.meta.store.connect({ apiKey: "meta-key", variant: "meta" });
    expect(await resolveHarnessCredentials(sandbox, { agent: "meta" })).toEqual({ ok: false, message: expect.stringContaining("doesn't run under the Claude Code harness") });
});

describe.each(ON_CLAUDE_CODE.map((provider) => ({ provider })))("a $provider turn", ({ provider }) => {
    // The estate a choice-less sign-in would use: what a single-estate provider always mints.
    const defaultVariant = mintedVariant(provider)!;
    const withKey = async (variant: string = defaultVariant.id) => {
        const sandbox = services({});
        await sandbox.minted[provider].store.connect({ apiKey: "vendor-key", variant });
        return sandbox;
    };

    test("points the harness at the estate's own Anthropic endpoint with the minted key", async () => {
        const result = await resolveHarnessCredentials(await withKey(), { agent: provider });
        expect(result.ok).toBe(true);
        const endpoint = result.ok ? result.credentials.endpoint : undefined;
        expect(endpoint?.baseUrl).toBe(defaultVariant.anthropicBase);
        expect(endpoint?.authToken).toBe("vendor-key");
        // The harness appends `/v1/messages` itself; a base URL that already has one 404s mid-conversation.
        expect(endpoint?.baseUrl).not.toMatch(/\/v\d+$/);
        // Vendor is named so a 429 here doesn't report as Claude's; no `capacity`, so a refusal is asked of the vendor, whose
        // words tell a spent plan from a model it lacks.
        expect(result.ok && result.credentials.allowance).toEqual({ vendor: PROVIDER_VENDOR[provider] });
    });

    // Another connected account would take the conversation somewhere nobody chose; which one is the person's call.
    test("refuses a named account that is no longer connected, rather than running on the first one", async () => {
        expect(await resolveHarnessCredentials(await withKey(), { agent: provider, account: "disconnected" })).toEqual({
            ok: false,
            message: expect.stringContaining("account this conversation runs on is no longer connected"),
        });
    });

    test("carries no Claude subscription token into the vendor's environment", async () => {
        const result = await resolveHarnessCredentials(await withKey(), { agent: provider });
        const env = harnessEnv(result.ok ? harnessCredentialOf(result.credentials) : { kind: "container" }, {
            model: result.ok ? result.credentials.endpoint?.model : undefined,
        });
        expect(env["ANTHROPIC_AUTH_TOKEN"]).toBe("vendor-key");
        expect(env["CLAUDE_CODE_OAUTH_TOKEN"]).toBeUndefined();
    });

    test("resolves a model the catalog actually offers, whatever the picker held", async () => {
        const sandbox = await withKey();
        const catalog = await sandbox.minted[provider].catalogOf(defaultVariant.id).models();
        const result = await resolveHarnessCredentials(sandbox, { agent: provider, model: "a-model-the-vendor-retired" });
        // A pick the catalog no longer offers falls to its default rather than being sent and refused.
        expect(result.ok && result.credentials.endpoint?.model).toBe(catalog.default);
    });

    // One case per estate the provider sells through: Z.ai's two hosts exist because a mainland key sent to api.z.ai
    // reads as a bad credential, not as the wrong host.
    test.each((mintedVariants(provider) ?? []).map((variant) => ({ variant })))("on $variant.id dials that estate's host", async ({ variant }) => {
        const result = await resolveHarnessCredentials(await withKey(variant.id), { agent: provider });
        expect(result.ok && result.credentials.endpoint?.baseUrl).toBe(variant.anthropicBase);
    });

    // Refused rather than silently defaulted to another host: that would spend the turn on an auth error about a
    // perfectly good key, pointing the user at their credential instead of their connection.
    test("an account from an estate this sandbox no longer offers is refused rather than defaulted", async () => {
        const result = await resolveHarnessCredentials(await withKey("an-estate-that-was-retired"), { agent: provider });
        expect(result.ok).toBe(false);
        expect(!result.ok && result.code).toBe("subscription-required");
        expect(!result.ok && result.message).toContain("Connect it again");
    });

    test("with no key connected, refuses by naming what to connect rather than falling through to Claude", async () => {
        const result = await resolveHarnessCredentials(services({}), { agent: provider });
        expect(result.ok).toBe(false);
        expect(!result.ok && result.code).toBe("subscription-required");
        expect(!result.ok && result.message).toContain(PROVIDER_ACCESS[provider].requirement);
    });
});
