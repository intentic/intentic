import { createHash } from "node:crypto";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { endpointIdOf, endpointProvider, PROVIDER_VENDOR, providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { DEEPSEEK_ROOT } from "@intentic/sandbox-contract/models/key-providers";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { profileEfforts, type ResolvedReasoning, templateArgsToSend } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import { NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import { isLocalModelServer } from "@intentic/sandbox-contract/models/harness/harness-profile";
import { LOCAL_FIRST_TOKEN_MS } from "../../../agent/run/decide/turn-timeouts.js";
import { modelEndpoint, modelEndpoints } from "../../../endpoints/model-endpoints.js";
import { opt } from "../../../opt.js";
import { type ModelRoute, resolveRoute, type RouteDeps, routeSlug, routeUrl, type RouteWire } from "../../../agent/providers/routes/model-routes.js";
import type { OpenCodeConfig } from "../opencode-config.js";

// The providers OpenCode hosts from a route (agent/providers/routes/model-routes.ts): every route the loop could take
// now, one OpenCode provider entry each, written into the shared server's config at spawn beside xAI and Google. A
// ChatGPT plan and Kimi through the translator, each Z.ai account on its own estate's Chat Completions root with its
// minted key, and each endpoint the owner configured, straight at it in its own protocol. OpenCode fixes its providers
// at spawn, so the service compares this set at each hosted turn's acquisition and restarts an idle server when it
// changed (opencode.ts).

// One hosted provider as the server is told about it. `base` is what the privacy shield's gateway stands in for.
export interface OpenCodeRouteEntry {
    // The OpenCode provider id a turn names: `intentic-<provider>`, and the account after it where the provider keeps
    // several keys of its own (each its own entry, since each is its own key).
    readonly id: string;
    readonly provider: AgentProvider;
    // What a failure sentence calls the backend.
    readonly label: string;
    readonly wire: RouteWire;
    readonly base: string;
    readonly path: string;
    readonly token: string;
    readonly headers?: Readonly<Record<string, string>>;
    // The provider the gateway session and trust are keyed on.
    readonly shield: string;
    // The vendor whose own API an endpoint is, whatever stands in for its address (the shield's gateway, a runner's parent).
    readonly vendor?: string;
    readonly models: readonly OpenCodeRouteModel[];
}

interface OpenCodeRouteModel {
    readonly id: string;
    readonly efforts?: readonly string[];
    readonly acceptsImages?: boolean;
    readonly contextWindow?: number;
    // What the endpoint's Reasoning field declares for this model (endpoint-reasoning.ts): straight at the endpoint,
    // OpenCode is the one loop that can carry its thinking switch, budget and template arguments.
    readonly reasoning?: ResolvedReasoning;
}

// Every hosted provider's id starts so, which is how the service tells a hosted acquisition from xAI's or Google's.
// Google's own `intentic-gemini` predates it and is not one: no provider named `gemini` is ever hosted.
export const ROUTE_ID_PREFIX = "intentic-route-";

// A route's OpenCode provider id: one per provider, or per (provider, account) where the route picked a stored key.
export const openCodeRouteId = (provider: AgentProvider, account?: string): string =>
    `${ROUTE_ID_PREFIX}${routeSlug(provider)}${account === undefined ? "" : `--${routeSlug(account)}`}`;

// What a failure sentence calls a hosted backend, read back off its id: the vendor whose allowance it spends, or the
// endpoint's own id. Undefined for an id no route makes.
export const routeLabelOf = (providerID: string): string | undefined => {
    if (!providerID.startsWith(ROUTE_ID_PREFIX)) {
        return undefined;
    }
    const slug = providerID.slice(ROUTE_ID_PREFIX.length).split("--")[0] ?? "";
    if (slug.startsWith("endpoint-")) {
        return slug.slice("endpoint-".length);
    }
    const provider = NATIVE_PROVIDERS.find((native) => native === slug);
    return provider === undefined ? undefined : PROVIDER_VENDOR[provider];
};

// Which AI SDK package speaks each wire, as OpenCode 2.0.26 bundles them (the `aisdk:` prefix names a bundled one).
const PACKAGE = {
    "openai-responses": "aisdk:@ai-sdk/openai",
    "openai-chat": "aisdk:@ai-sdk/openai-compatible",
    "anthropic-messages": "aisdk:@ai-sdk/anthropic",
} as const satisfies Record<RouteWire, string>;

// Mistral streams thinking as a list where Chat Completions has text, which ends a turn on the generic package ("Invalid …
// stream event"). Its own reads that and sends the thinking back.
const MISTRAL_PACKAGE = "aisdk:@ai-sdk/mistral";
const mistralEntry = (entry: Pick<OpenCodeRouteEntry, "wire" | "vendor">): boolean => entry.wire === "openai-chat" && entry.vendor === "mistral";

// How long a hosted request may go without its response's headers, and its stream without a chunk, before OpenCode
// retries it: under the turn's two-minute silence limit, well over a thinking model's pause, as for Google.
const ROUTE_HEADER_TIMEOUT_MS = 100_000;
const ROUTE_CHUNK_TIMEOUT_MS = 100_000;

// An endpoint on the owner's own hardware (isLocalModelServer: the sandbox's own llama-server, Ollama, LM Studio) may
// read a long prompt for minutes before its first token, and sends nothing meanwhile (Ollama sends not even its headers),
// so both waits are a local server's (decide/turn-timeouts.ts); the turn's watchdog stands back past them.
const routeTimeouts = (entry: Pick<OpenCodeRouteEntry, "provider" | "base">): { readonly headerTimeout: number; readonly chunkTimeout: number } =>
    endpointIdOf(entry.provider) !== undefined && isLocalModelServer(entry.base)
        ? { headerTimeout: LOCAL_FIRST_TOKEN_MS, chunkTimeout: LOCAL_FIRST_TOKEN_MS }
        : { headerTimeout: ROUTE_HEADER_TIMEOUT_MS, chunkTimeout: ROUTE_CHUNK_TIMEOUT_MS };

type ProviderConfigs = NonNullable<OpenCodeConfig["providers"]>;
type ModelConfig = NonNullable<ProviderConfigs[string]["models"]>[string];

// What a model's requests carry beside their effort, from its endpoint's Reasoning field: on Chat Completions the
// template arguments (an explicit Thinking choice written over their `enable_thinking`), on Anthropic Messages the
// thinking switch and its budget. Responses has no place for either. Undefined where the profile declares neither.
type RequestBody = NonNullable<ModelConfig["body"]>;
const anthropicThinking = (reasoning: ResolvedReasoning): RequestBody | undefined => {
    if (reasoning.thinking === false) {
        return { type: "disabled" };
    }
    return reasoning.budgetTokens === undefined ? undefined : { type: "enabled", budget_tokens: reasoning.budgetTokens };
};
const reasoningBody = (wire: RouteWire, reasoning: ResolvedReasoning | undefined): RequestBody | undefined => {
    if (reasoning === undefined) {
        return undefined;
    }
    if (wire === "openai-chat") {
        const args = templateArgsToSend(reasoning);
        return args === undefined ? undefined : { chat_template_kwargs: args };
    }
    if (wire === "anthropic-messages") {
        const thinking = anthropicThinking(reasoning);
        return thinking === undefined ? undefined : { thinking };
    }
    return undefined;
};

// One variant per reasoning tier the model takes, set the way each package takes it: the Responses package and Mistral's as
// their own `reasoningEffort` option, Chat Completions as the request's `reasoning_effort`, with the model's own body repeated so a
// variant's body cannot drop the template arguments. The tiers are the endpoint's declared ones where it declares any
// (none under `omit`), else the catalog's. Anthropic's thinking takes a budget, not a tier, so a model there offers none
// rather than one OpenCode would send wrong.
const variantsOf = (entry: OpenCodeRouteEntry, model: OpenCodeRouteModel, body: RequestBody | undefined): ModelConfig["variants"] => {
    const efforts = profileEfforts(model.reasoning, "opencode") ?? model.efforts;
    if (efforts === undefined || efforts.length === 0 || entry.wire === "anthropic-messages") {
        return undefined;
    }
    const asOption = entry.wire === "openai-responses" || mistralEntry(entry);
    return efforts.map((tier) =>
        asOption ? { id: tier, settings: { reasoningEffort: tier } } : { id: tier, body: { ...body, reasoning_effort: tier } },
    );
};

// What a model is declared as. OpenCode has no catalog row for any of these, so a capability left out reads as absent:
// tools said outright, and pictures where the model or the whole route (ChatGPT) takes them.
const modelConfig = (entry: OpenCodeRouteEntry, model: OpenCodeRouteModel): ModelConfig => {
    const body = reasoningBody(entry.wire, model.reasoning);
    return {
        name: model.id,
        capabilities: { tools: true, input: (model.acceptsImages ?? entry.provider === "codex") ? ["text", "image"] : ["text"], output: ["text"] },
        ...opt("body", body),
        ...opt("variants", variantsOf(entry, model, body)),
        ...opt("limit", model.contextWindow === undefined ? undefined : { context: model.contextWindow }),
    };
};

// The server's provider entries for every hosted route; `gateway` is the privacy shield's stand-in for an entry's base,
// absent while the shield is off.
export const routeProviderConfig = (entries: readonly (OpenCodeRouteEntry & { readonly gateway?: string })[]): ProviderConfigs =>
    Object.fromEntries(
        entries
            .filter((entry) => entry.models.length > 0)
            .map((entry) => [
                entry.id,
                {
                    name: entry.label,
                    package: mistralEntry(entry) ? MISTRAL_PACKAGE : PACKAGE[entry.wire],
                    // These routes have custom ids and the shield can hide the host. Always replay DeepSeek's
                    // reasoning_content with tool calls, as its native OpenCode provider does.
                    ...(entry.wire === "openai-chat" && entry.base === DEEPSEEK_ROOT
                        ? { compatibility: { reasoningField: "reasoning_content", requireReasoning: true, maxTokensField: "max_tokens" } }
                        : {}),
                    settings: {
                        baseURL: routeUrl(entry, entry.gateway),
                        apiKey: entry.token,
                        ...routeTimeouts(entry),
                    },
                    ...opt("headers", entry.headers === undefined ? undefined : { ...entry.headers }),
                    models: Object.fromEntries(entry.models.map((model) => [model.id, modelConfig(entry, model)])),
                },
            ]),
    );

// What a server was booted with, compared at the next hosted acquisition: membership, where each entry sends, which key
// it holds (hashed, so a reconnected key restarts the server without the key sitting in memory twice), and each model's
// declared shape, its endpoint's reasoning profile included. Not the order discovery returned.
export const routeSignature = (entries: readonly OpenCodeRouteEntry[]): string =>
    JSON.stringify(
        [...entries]
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((entry) => [
                entry.id,
                entry.wire,
                entry.base,
                entry.path,
                createHash("sha256").update(entry.token).digest("hex").slice(0, 16),
                entry.headers ?? {},
                [...entry.models]
                    .sort((a, b) => a.id.localeCompare(b.id))
                    .map((model) => [model.id, [...(model.efforts ?? [])], model.acceptsImages, model.contextWindow ?? 0, model.reasoning ?? null]),
            ]),
    );

// What the route resolver answers for one hosted pair, as the entry the server is told about, with its catalog's rows.
const entryOf = (route: ModelRoute, models: readonly Model[]): OpenCodeRouteEntry => ({
    id: openCodeRouteId(route.provider, route.account),
    provider: route.provider,
    label: providerLabel(route.provider),
    wire: route.wire,
    base: route.endpoint.base,
    path: route.endpoint.path,
    token: route.endpoint.token,
    ...opt("headers", route.endpoint.headers),
    shield: route.shield,
    ...opt("vendor", route.vendor),
    // The translator re-serves an endpoint under `<id>/<model>`; straight at it, the id is the endpoint's own.
    models: models.map((model) => ({
        id: model.id,
        ...opt("efforts", model.efforts),
        ...opt("acceptsImages", model.acceptsImages),
        ...opt("contextWindow", model.contextWindow),
        ...opt("reasoning", model.reasoning),
    })),
});

const catalogOf = async (services: RouteDeps, route: ModelRoute): Promise<readonly Model[]> => {
    const endpointId = endpointIdOf(route.provider);
    if (endpointId !== undefined) {
        const config = (await modelEndpoint(services, endpointId))?.config;
        return config === undefined ? [] : (await services.endpointModels.models(endpointId, config)).models;
    }
    if (route.provider === "zai") {
        // The estate's own catalog, the one the route validated its model against.
        const accounts = await services.minted.zai.store.credentials();
        const variant = accounts.find((account) => account.id === route.account)?.variant;
        return variant === undefined ? [] : (await services.minted.zai.catalogOf(variant).models()).models;
    }
    return route.provider === "codex" || route.provider === "kimi" ? (await services.providerCatalogs[route.provider].models()).models : [];
};

// Every (provider, account) OpenCode could host now: the translator's ChatGPT and Kimi pools, each connected Z.ai key,
// and each configured endpoint.
const candidates = async (services: RouteDeps): Promise<{ readonly provider: AgentProvider; readonly account?: string }[]> => {
    const translator: { provider: AgentProvider }[] = [{ provider: "codex" }, { provider: "kimi" }];
    const zai = (await services.minted.zai.store.credentials()).map((account) => ({ provider: "zai" as const, account: account.id }));
    const endpoints = (await modelEndpoints(services)).map(({ id }) => ({ provider: endpointProvider(id) }));
    return [...translator, ...zai, ...endpoints];
};

// The hosted entries for every route that resolves now. A route that refuses (nobody signed in, a translator missing, an
// endpoint not serving) or whose catalog can't be read is left out: its turn is refused in the resolver's own words,
// and the server boots with the rest.
export const openCodeRouteEntries = async (services: RouteDeps): Promise<OpenCodeRouteEntry[]> => {
    const found = await Promise.all(
        (await candidates(services)).map(async ({ provider, account }) => {
            try {
                const resolved = await resolveRoute(services, { provider, loop: "opencode", account });
                if (!resolved.ok) {
                    return [];
                }
                const models = await catalogOf(services, resolved.route);
                return models.length === 0 ? [] : [entryOf(resolved.route, models)];
            } catch {
                // a route that can't be read now is a provider the server boots without, not a failed boot
                return [];
            }
        }),
    );
    return found.flat();
};
