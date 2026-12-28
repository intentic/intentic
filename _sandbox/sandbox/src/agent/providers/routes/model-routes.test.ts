import type { AgentLoop, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { mintedVariants } from "@intentic/sandbox-contract/models/provider-specs";
import { PROVIDER_VENDOR, TRIAL_PROVIDER } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Services } from "../../../composition.js";
import { services, withTranslator } from "../../../harness/route-services.testing.js";
import { testConfig } from "../../../env.config.testing.js";
import { type ModelRoute, resolveRoute, routeReadiness, routeUrl } from "./model-routes.js";
import { testGatewayBase as gatewayOf } from "../translator-gateway.testing.js";

// Every (provider, loop) pair resolved the way the loop will dial it. Today's Claude Code pairs are pinned to the exact
// credentials the harness carried before the resolver existed; the Codex and OpenCode pairs to the wire and the URL
// each vendor documents for that loop.

const TRANSLATED = { accounts: async () => ({ codex: [{ name: "c.json", label: "c" }], grok: [{ name: "g.json", label: "g" }], kimi: [{ name: "k.json", label: "k" }], gemini: [] }) };

const translated = (): Services => services({ config: withTranslator, cliProxy: TRANSLATED });

const routed = async (sandbox: Services, provider: AgentProvider, loop: AgentLoop, extra: { model?: string; account?: string } = {}): Promise<ModelRoute> => {
    const result = await resolveRoute(sandbox, { provider, loop, ...extra });
    if (!result.ok) {
        throw new Error(`${provider} on ${loop} refused: ${result.message}`);
    }
    return result.route;
};

const refusal = async (sandbox: Services, provider: AgentProvider, loop: AgentLoop): Promise<string> => {
    const result = await resolveRoute(sandbox, { provider, loop });
    if (result.ok) {
        throw new Error(`${provider} on ${loop} resolved, expected a refusal`);
    }
    return result.message;
};

const withEndpoint = async (sandbox: Services, id: string, config: { baseUrl: string; protocol: "openai" | "anthropic"; apiKey?: string; headers?: string }): Promise<Services> => {
    await sandbox.capabilities.upsert({ id, kind: "endpoint", config });
    return sandbox;
};

const endpointCatalog = (models: readonly string[]): Pick<Services, "endpointModels"> => ({
    endpointModels: {
        models: async () => ({ models: models.map((id) => ({ id, label: id, contextWindow: 131_072 })), default: models[0] ?? "" }),
        voices: async () => [],
        forget: async () => {},
    },
});

describe("the Claude Code loop, as the harness dialled it before routes", () => {
    // The root is the daemon's translator gateway for that provider, which places each request on one of its accounts.
    test.each(["codex", "grok", "kimi"] as const)("%s rides the translator gateway's root with its bearer and a catalog model", async (provider) => {
        const route = await routed(translated(), provider, "claude-code", { model: "retired" });
        const catalog = await translated().providerCatalogs[provider].models();
        expect(route.wire).toBe("anthropic-messages");
        expect(route.endpoint).toEqual({ base: gatewayOf(provider), path: "", token: withTranslator.translator.token });
        expect(route.model).toBe(catalog.default);
        expect(route.account).toBeUndefined();
        expect(route.allowance?.vendor).toBe(PROVIDER_VENDOR[provider]);
        expect(route.allowance?.capacity).toBeTypeOf("function");
        expect(route.shield).toBe(provider);
    });

    test("a subscription's model carries the window its plan gives it", async () => {
        const sandbox = services({ config: withTranslator, cliProxy: { ...TRANSLATED, contextWindow: async () => 262_144 } });
        expect((await routed(sandbox, "kimi", "claude-code")).modelRow?.contextWindow).toBe(262_144);
    });

    test("an OpenAI-compatible endpoint rides the translator's entry under its own prefix", async () => {
        const sandbox = await withEndpoint(services({ config: withTranslator, ...endpointCatalog(["qwen3"]) }), "lab", { baseUrl: "http://lab.test/v1", protocol: "openai", apiKey: "owner" });
        const route = await routed(sandbox, "endpoint/lab", "claude-code");
        expect(route.endpoint).toEqual({ base: withTranslator.translator.url, path: "", token: withTranslator.translator.token });
        expect(route.model).toBe("lab/qwen3");
    });

    test("an Anthropic endpoint is dialled straight, its own key and no version segment", async () => {
        const sandbox = await withEndpoint(services({ config: withTranslator, ...endpointCatalog(["m"]) }), "relay", { baseUrl: "https://relay.test/v1", protocol: "anthropic", apiKey: "owner" });
        const route = await routed(sandbox, "endpoint/relay", "claude-code");
        expect(route.endpoint).toEqual({ base: "https://relay.test", path: "", token: "owner" });
        expect(route.via).toBe("endpoint");
    });

    test("one with no key and headers of its own is dialled with those", async () => {
        const sandbox = await withEndpoint(services({ config: withTranslator, ...endpointCatalog(["m"]) }), "relay", { baseUrl: "http://relay.test", protocol: "anthropic", headers: "X-Team: core" });
        expect((await routed(sandbox, "endpoint/relay", "claude-code")).endpoint).toEqual({ base: "http://relay.test", path: "", token: "", headers: { "X-Team": "core" } });
    });

    // Retired on 2026-12-21: whatever still names it (a job's ladder, a runner's turn) is told so before any model is
    // called, on every loop, in the words that offer another model.
    test("the free trial is refused as ended", async () => {
        const result = await resolveRoute(services({ config: withTranslator }), { provider: TRIAL_PROVIDER, loop: "claude-code" });
        expect(result).toEqual({ ok: false, code: "trial-unavailable", message: "The free trial has ended. Connect your own AI plan in Sandbox ▸ Models to keep going." });
    });
});

describe("Z.ai on each loop, on the minted key aimed at the estate's own endpoint for that wire", () => {
    test.each((mintedVariants("zai") ?? []).map((variant) => ({ variant })))("$variant.id", async ({ variant }) => {
        const sandbox = services({});
        const { id } = await sandbox.minted.zai.store.connect({ apiKey: "zai-key", variant: variant.id });
        const claude = await routed(sandbox, "zai", "claude-code");
        const codex = await routed(sandbox, "zai", "codex");
        const opencode = await routed(sandbox, "zai", "opencode");
        expect(routeUrl(claude.endpoint)).toBe(variant.anthropicBase ?? "an Anthropic root");
        expect(codex.wire).toBe("openai-responses");
        expect(routeUrl(codex.endpoint)).toBe(variant.responsesBase ?? "a Responses root");
        expect(opencode.wire).toBe("openai-chat");
        expect(routeUrl(opencode.endpoint)).toBe(variant.catalogBase);
        for (const route of [claude, codex, opencode]) {
            expect(route.endpoint.token).toBe("zai-key");
            expect(route.account).toBe(id);
            expect(route.attribution).toBe(id);
            expect(route.allowance).toEqual({ vendor: "Z.ai" });
        }
    });

    test("a named account that is gone refuses on every loop, rather than running on another", async () => {
        const sandbox = services({});
        await sandbox.minted.zai.store.connect({ apiKey: "zai-key", variant: "zai" });
        for (const loop of ["codex", "opencode"] as const) {
            const result = await resolveRoute(sandbox, { provider: "zai", loop, account: "disconnected" });
            expect(!result.ok && result.message).toContain("no longer connected");
        }
    });
});

describe("Codex as a host, on the Responses wire", () => {
    test.each(["kimi", "grok"] as const)("%s rides the translator gateway's versioned root", async (provider) => {
        const route = await routed(translated(), provider, "codex");
        expect(route.wire).toBe("openai-responses");
        expect(routeUrl(route.endpoint)).toBe(`${gatewayOf(provider)}/v1`);
        expect(route.model).toBe((await translated().providerCatalogs[provider].models()).default);
    });

    test("an OpenAI-compatible endpoint rides the translator's Responses surface for it", async () => {
        const sandbox = await withEndpoint(services({ config: withTranslator, ...endpointCatalog(["qwen3"]) }), "lab", { baseUrl: "http://lab.test/v1", protocol: "openai" });
        const route = await routed(sandbox, "endpoint/lab", "codex");
        expect(routeUrl(route.endpoint)).toBe(`${withTranslator.translator.url}/v1`);
        expect(route.model).toBe("lab/qwen3");
        expect(route.modelRow?.contextWindow).toBe(131_072);
    });

    test("an Anthropic endpoint is refused, since nothing translates it to Responses", async () => {
        const sandbox = await withEndpoint(services({ config: withTranslator, ...endpointCatalog(["m"]) }), "relay", { baseUrl: "https://relay.test", protocol: "anthropic" });
        expect(await refusal(sandbox, "endpoint/relay", "codex")).toContain("Responses");
    });

    test("a provider this loop cannot serve says what to do: Meta's key, no sign-in, no translator", async () => {
        const meta = services({});
        await meta.minted.meta.store.connect({ apiKey: "meta-key", variant: "meta" });
        expect(await refusal(meta, "meta", "codex")).toContain("doesn't run on Codex");
        expect(await refusal(services({ config: withTranslator }), "kimi", "codex")).toBe("Connect your Kimi Code subscription in Sandbox ▸ Agent to run Kimi Code on Codex.");
        expect(await refusal(services({ config: testConfig, cliProxy: TRANSLATED }), "grok", "codex")).toContain("no model translator");
    });
});

describe("OpenCode as a host", () => {
    test("a ChatGPT plan rides the translator gateway's Responses surface, Kimi its Chat Completions", async () => {
        const chatgpt = await routed(translated(), "codex", "opencode");
        const kimi = await routed(translated(), "kimi", "opencode");
        expect(chatgpt.wire).toBe("openai-responses");
        expect(kimi.wire).toBe("openai-chat");
        expect(routeUrl(chatgpt.endpoint)).toBe(`${gatewayOf("codex")}/v1`);
        expect(routeUrl(kimi.endpoint)).toBe(`${gatewayOf("kimi")}/v1`);
    });

    test("an endpoint is dialled straight in its own protocol, key and headers included", async () => {
        const sandbox = services({ config: testConfig, ...endpointCatalog(["qwen3"]) });
        await withEndpoint(sandbox, "lab", { baseUrl: "http://lab.test/api/v2", protocol: "openai", apiKey: "owner", headers: "X-Team: core" });
        await withEndpoint(sandbox, "relay", { baseUrl: "https://relay.test", protocol: "anthropic", apiKey: "owner" });
        const lab = await routed(sandbox, "endpoint/lab", "opencode");
        const relay = await routed(sandbox, "endpoint/relay", "opencode");
        expect(lab).toMatchObject({ wire: "openai-chat", via: "endpoint", model: "qwen3", endpoint: { base: "http://lab.test/api", path: "/v2", token: "owner", headers: { "X-Team": "core" } } });
        expect(relay).toMatchObject({ wire: "anthropic-messages", model: "qwen3", endpoint: { base: "https://relay.test", path: "/v1", token: "owner" } });
    });

    test("Grok and Google stay on OpenCode's own entries, which no route describes", async () => {
        expect(await refusal(translated(), "grok", "opencode")).toContain("doesn't run on OpenCode here");
        expect(await refusal(translated(), "gemini", "opencode")).toContain("doesn't run on OpenCode here");
    });
});

describe("readiness, from what is on file alone", () => {
    test("a pair whose sign-in exists is ready; one whose sign-in nobody made says what to connect", async () => {
        const sandbox = services({ config: withTranslator, cliProxy: { accounts: async () => ({ codex: [{ name: "c.json", label: "c" }], grok: [], kimi: [], gemini: [] }) } });
        expect(await routeReadiness(sandbox, "codex", "opencode")).toEqual({ ready: true });
        expect(await routeReadiness(sandbox, "grok", "codex")).toEqual({ ready: false, detail: "Connect your SuperGrok subscription in Sandbox ▸ Agent to run Grok on Codex." });
    });
});

test("a renamed DeepSeek key reaches each native API without a translator or a model prefix", async () => {
    const sandbox = await withEndpoint(services({ config: testConfig, ...endpointCatalog(["deepseek-flash", "deepseek-v4-pro"]) }), "work", {
        baseUrl: "https://api.deepseek.com/v1",
        protocol: "openai",
        apiKey: "fixture",
    });
    for (const [loop, wire, url] of [
        ["claude-code", "anthropic-messages", "https://api.deepseek.com/anthropic"],
        ["codex", "openai-responses", "https://api.deepseek.com"],
        ["opencode", "openai-chat", "https://api.deepseek.com/v1"],
    ] as const) {
        const route = await routed(sandbox, "endpoint/work", loop, { model: "deepseek-v4-pro" });
        expect(route).toMatchObject({ wire, via: "endpoint", model: "deepseek-v4-pro", shield: "endpoint/work", endpoint: { token: "fixture" } });
        expect(routeUrl(route.endpoint)).toBe(url);
        expect(await routeReadiness(sandbox, "endpoint/work", loop)).toEqual({ ready: true });
    }
});

test("a gateway serving DeepSeek models keeps its own route and credentials", async () => {
    const sandbox = await withEndpoint(services({ config: withTranslator, ...endpointCatalog(["deepseek-flash"]) }), "deepseek", {
        baseUrl: "https://example.test/deepseek/v1",
        protocol: "openai",
        apiKey: "gateway",
    });
    const route = await routed(sandbox, "endpoint/deepseek", "claude-code");
    expect(route).toMatchObject({ via: "translator", model: "deepseek/deepseek-flash" });
    expect(route.endpoint.base).toBe(withTranslator.translator.url);
});

test("a Mistral key reaches Codex and OpenCode on its own API, and Claude Code through the translator", async () => {
    const sandbox = await withEndpoint(services({ config: withTranslator, ...endpointCatalog(["mistral-large-4-0"]) }), "work", {
        baseUrl: "https://api.eu.mistral.ai/v1",
        protocol: "openai",
        apiKey: "fixture",
    });
    for (const [loop, wire] of [
        ["codex", "openai-responses"],
        ["opencode", "openai-chat"],
    ] as const) {
        const route = await routed(sandbox, "endpoint/work", loop);
        expect(route).toMatchObject({ wire, via: "endpoint", model: "mistral-large-4-0", shield: "endpoint/work", endpoint: { token: "fixture" } });
        expect(routeUrl(route.endpoint)).toBe("https://api.eu.mistral.ai/v1");
        expect(await routeReadiness(sandbox, "endpoint/work", loop)).toEqual({ ready: true });
    }
    expect(await routed(sandbox, "endpoint/work", "claude-code")).toMatchObject({ via: "translator", model: "work/mistral-large-4-0", endpoint: { base: withTranslator.translator.url } });
});
