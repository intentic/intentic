import type { ResolvedReasoning } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import { services, withTranslator } from "../../../harness/route-services.testing.js";
import { type OpenCodeRouteEntry, openCodeRouteEntries, openCodeRouteId, routeLabelOf, routeProviderConfig, routeSignature } from "./opencode-routes.js";

// The hosted providers as the shared OpenCode server is told about them: one entry per route the resolver answers, each
// speaking its wire through the SDK package OpenCode bundles for it.

const entry = (overrides: Partial<OpenCodeRouteEntry> = {}): OpenCodeRouteEntry => ({
    id: "intentic-route-codex",
    provider: "codex",
    label: "Codex",
    wire: "openai-responses",
    base: "http://127.0.0.1:8788",
    path: "/v1",
    token: "local-bearer",
    shield: "codex",
    models: [{ id: "gpt-5.5", efforts: ["low", "high"], contextWindow: 400_000 }],
    ...overrides,
});

test("each wire is spoken through its own bundled package, tiers set the way that package takes them", () => {
    const providers = routeProviderConfig([
        entry(),
        entry({ id: "intentic-route-kimi", provider: "kimi", label: "Kimi Code", wire: "openai-chat", models: [{ id: "kimi-k3", efforts: ["high"] }] }),
        entry({ id: "intentic-route-endpoint-relay", provider: "endpoint/relay", label: "relay", wire: "anthropic-messages", models: [{ id: "m", efforts: ["high"] }] }),
    ]);
    expect(providers["intentic-route-codex"]).toMatchObject({
        package: "aisdk:@ai-sdk/openai",
        settings: { baseURL: "http://127.0.0.1:8788/v1", apiKey: "local-bearer" },
        models: {
            "gpt-5.5": {
                capabilities: { tools: true, input: ["text", "image"], output: ["text"] },
                variants: [
                    { id: "low", settings: { reasoningEffort: "low" } },
                    { id: "high", settings: { reasoningEffort: "high" } },
                ],
                limit: { context: 400_000 },
            },
        },
    });
    expect(providers["intentic-route-kimi"]).toMatchObject({
        package: "aisdk:@ai-sdk/openai-compatible",
        models: { "kimi-k3": { capabilities: { input: ["text"] }, variants: [{ id: "high", body: { reasoning_effort: "high" } }] } },
    });
    // Anthropic's thinking takes a budget, not a tier: no variant OpenCode would send wrong.
    expect(providers["intentic-route-endpoint-relay"]?.package).toBe("aisdk:@ai-sdk/anthropic");
    expect(providers["intentic-route-endpoint-relay"]?.models?.["m"]?.variants).toBeUndefined();
});

test("the signature moves with a reconnected key, a new model and a changed reasoning profile, not with the order discovery returned", () => {
    const two = [entry(), entry({ id: "intentic-route-kimi", provider: "kimi" })];
    expect(routeSignature(two)).toBe(routeSignature(two.toReversed()));
    expect(routeSignature([entry({ token: "rotated" })])).not.toBe(routeSignature([entry()]));
    expect(routeSignature([entry({ models: [{ id: "gpt-5.5" }, { id: "gpt-5.6" }] })])).not.toBe(routeSignature([entry()]));
    const reasoned = entry({ models: [{ id: "gpt-5.5", efforts: ["low", "high"], contextWindow: 400_000, reasoning: { mode: "omit" } }] });
    expect(routeSignature([reasoned])).not.toBe(routeSignature([entry()]));
});

// Straight at an endpoint, OpenCode is the loop that carries what its Reasoning field declares: the effort tiers it lists
// (none under omit), the template arguments on Chat Completions, the thinking switch and budget on Anthropic Messages.
const LAB = { id: "intentic-route-endpoint-lab", provider: "endpoint/lab", label: "lab", wire: "openai-chat" } as const;

test("an endpoint's declared tiers replace the catalog's, tiers Claude Code cannot say included, and omit offers none", () => {
    const providers = routeProviderConfig([
        entry({
            ...LAB,
            models: [
                { id: "gpt-oss:20b", efforts: ["high"], reasoning: { mode: "inherit", allowedEfforts: ["minimal", "low"] } },
                { id: "qwen3:32b", efforts: ["high"], reasoning: { mode: "omit" } },
                { id: "llama3", efforts: ["high"] },
            ],
        }),
    ]);
    const models = providers[LAB.id]?.models;
    expect(models?.["gpt-oss:20b"]?.variants).toEqual([
        { id: "minimal", body: { reasoning_effort: "minimal" } },
        { id: "low", body: { reasoning_effort: "low" } },
    ]);
    expect(models?.["qwen3:32b"]?.variants).toBeUndefined();
    // A model the profile does not reach keeps the catalog's own tiers.
    expect(models?.["llama3"]?.variants).toEqual([{ id: "high", body: { reasoning_effort: "high" } }]);
});

test("template arguments ride every request on Chat Completions, an explicit Thinking choice over their enable_thinking", () => {
    const reasoning: ResolvedReasoning = { mode: "inherit", allowedEfforts: ["low"], thinking: false, templateArgs: { enable_thinking: true, keep: 1 } };
    const model = routeProviderConfig([entry({ ...LAB, models: [{ id: "qwen3:32b", reasoning }] })])[LAB.id]?.models?.["qwen3:32b"];
    const kwargs = { chat_template_kwargs: { enable_thinking: false, keep: 1 } };
    expect(model?.body).toEqual(kwargs);
    // Repeated on the variant, so choosing a tier cannot drop them.
    expect(model?.variants).toEqual([{ id: "low", body: { ...kwargs, reasoning_effort: "low" } }]);
});

test("an Anthropic-protocol endpoint takes the thinking switch and its budget, and no template arguments", () => {
    const relay = { ...LAB, wire: "anthropic-messages" } as const;
    const bodyOf = (reasoning: ResolvedReasoning) =>
        routeProviderConfig([entry({ ...relay, models: [{ id: "m", reasoning }] })])[LAB.id]?.models?.["m"]?.body;
    expect(bodyOf({ mode: "inherit", budgetTokens: 8_000, templateArgs: { a: 1 } })).toEqual({ thinking: { type: "enabled", budget_tokens: 8_000 } });
    expect(bodyOf({ mode: "inherit", thinking: false, budgetTokens: 8_000 })).toEqual({ thinking: { type: "disabled" } });
    expect(bodyOf({ mode: "inherit", templateArgs: { a: 1 } })).toBeUndefined();
});

test("an endpoint on the owner's own hardware waits fifteen minutes for its headers and each chunk; a translator route on loopback does not", () => {
    const providers = routeProviderConfig([
        entry(),
        entry({ ...LAB, base: "http://host.docker.internal:11434", models: [{ id: "qwen3:32b" }] }),
        entry({
            id: "intentic-route-endpoint-cloud",
            provider: "endpoint/cloud",
            label: "cloud",
            wire: "openai-chat",
            base: "https://openrouter.ai/api",
        }),
    ]);
    expect(providers[LAB.id]?.settings).toMatchObject({ headerTimeout: 900_000, chunkTimeout: 900_000 });
    expect(providers["intentic-route-codex"]?.settings).toMatchObject({ headerTimeout: 100_000, chunkTimeout: 100_000 });
    expect(providers["intentic-route-endpoint-cloud"]?.settings).toMatchObject({ headerTimeout: 100_000, chunkTimeout: 100_000 });
});

test("an account's entry is its own id, and every id reads back to the name a failure sentence uses", () => {
    expect(openCodeRouteId("zai", "Z.ai-1")).toBe("intentic-route-zai--Z-ai-1");
    expect(routeLabelOf(openCodeRouteId("zai", "Z.ai-1"))).toBe("Z.ai");
    expect(routeLabelOf(openCodeRouteId("codex"))).toBe("ChatGPT");
    expect(routeLabelOf(openCodeRouteId("endpoint/lab"))).toBe("lab");
    expect(routeLabelOf("xai")).toBeUndefined();
});

test("the entries are every route that resolves now: the translator's pools signed in, each Z.ai key, each endpoint", async () => {
    const sandbox = services({
        config: withTranslator,
        cliProxy: { accounts: async () => ({ codex: [], grok: [], kimi: [{ name: "k.json", label: "k" }], gemini: [] }) },
        endpointModels: { models: async () => ({ models: [{ id: "qwen3", label: "qwen3" }], default: "qwen3" }), voices: async () => [], forget: async () => {} },
    });
    const { id: account } = await sandbox.minted.zai.store.connect({ apiKey: "zai-key", variant: "zai" });
    await sandbox.capabilities.upsert({ id: "lab", kind: "endpoint", config: { baseUrl: "http://lab.test/v1", protocol: "openai", apiKey: "owner" } });

    const entries = await openCodeRouteEntries(sandbox);

    expect(entries.map((found) => found.id).toSorted()).toEqual(["intentic-route-endpoint-lab", "intentic-route-kimi", openCodeRouteId("zai", account)].toSorted());
    expect(entries.find((found) => found.provider === "zai")).toMatchObject({ base: "https://api.z.ai/api/coding/paas", path: "/v4", token: "zai-key", wire: "openai-chat" });
    expect(entries.find((found) => found.provider === "endpoint/lab")).toMatchObject({ base: "http://lab.test", path: "/v1", token: "owner", models: [{ id: "qwen3" }] });
});

test("OpenCode keeps DeepSeek tool history behind the shield and advertises vision only on Flash", () => {
    const models = [{ id: "deepseek-flash", acceptsImages: true, efforts: ["low", "high", "max"] }, { id: "deepseek-v4-pro", acceptsImages: false }];
    const route = entry({ ...LAB, base: "https://api.deepseek.com", vendor: "deepseek", models });
    const provider = routeProviderConfig([{ ...route, gateway: "http://shield.test" }])[route.id];
    expect(provider).toMatchObject({
        settings: { baseURL: "http://shield.test/v1" },
        compatibility: { reasoningField: "reasoning_content", requireReasoning: true, maxTokensField: "max_tokens" },
        models: {
            "deepseek-flash": { capabilities: { input: ["text", "image"] } },
            "deepseek-v4-pro": { capabilities: { input: ["text"] } },
        },
    });
    expect(provider?.models?.["deepseek-flash"]?.variants?.at(-1)).toEqual({ id: "max", body: { reasoning_effort: "max" } });
    // On a runner the address is its parent's, and the vendor is still DeepSeek.
    expect(routeProviderConfig([{ ...route, base: "http://127.0.0.1:4096/parent-models/work" }])[route.id]?.compatibility).toEqual(provider?.compatibility);
    // The same models behind somebody's gateway are that gateway's.
    const { vendor: _vendor, ...gateway } = route;
    expect(routeProviderConfig([{ ...gateway, base: "https://gateway.test" }])[route.id]?.compatibility).toBeUndefined();
    expect(routeSignature([route])).not.toBe(routeSignature([{ ...route, models: models.map((model) => ({ ...model, acceptsImages: false })) }]));
});

// The generic package ends a turn on Mistral's first thinking chunk, a list where Chat Completions has text.
test("OpenCode runs a Mistral key on Mistral's own package, behind the shield too", () => {
    const models = [{ id: "mistral-large-4-0", acceptsImages: true, efforts: ["low", "medium", "high"] }];
    const route = entry({ ...LAB, base: "https://api.mistral.ai", vendor: "mistral", models });
    const provider = routeProviderConfig([{ ...route, gateway: "http://shield.test" }])[route.id];
    expect(provider).toMatchObject({ package: "aisdk:@ai-sdk/mistral", settings: { baseURL: "http://shield.test/v1" } });
    expect(provider?.models?.["mistral-large-4-0"]?.variants).toEqual(["low", "medium", "high"].map((tier) => ({ id: tier, settings: { reasoningEffort: tier } })));
    // The same models behind somebody's gateway are that gateway's, on the protocol it speaks.
    const { vendor: _vendor, ...gateway } = route;
    expect(routeProviderConfig([{ ...gateway, base: "https://gateway.test" }])[route.id]?.package).toBe("aisdk:@ai-sdk/openai-compatible");
});
