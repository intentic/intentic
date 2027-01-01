import { setTimeout as sleep } from "node:timers/promises";
import type { Capability, EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { Services } from "../composition.js";
import { engineServing } from "../engines/engine-resolve.js";
import { isDeepSeek, isMistral, parseHeaders, versionedBase } from "./endpoint-config.js";
import { endpointConfigOf } from "./local-model.js";
import { mistralLevels } from "./mistral/mistral-models.js";
import { mistralRelayBase } from "./mistral/mistral-relay.js";

// An OpenAI-compatible endpoint, or a Gemini API key, expressed as a CLIProxyAPI provider entry, reusing the translator already in the image
// instead of a new adapter path. `prefix` namespaces models across endpoints as `<capability id>/<model>`. The rendered
// config is the source of truth; the Management API PUT only pushes it to a running proxy without a restart.

// Addresses a model as `<capability id>/<model>`; the credential resolver must parse it the same way.
export const endpointModelId = (id: string, model: string): string => `${id}/${model}`;

export interface CompatModel {
    readonly name: string;
    readonly alias: string;
    // Keeps an earlier turn's thinking in the request, as `reasoning_content`; dropped otherwise.
    readonly "is-compat"?: true;
    // The effort values the model takes, which a turn's own is fitted to. Left out, the translator assumes low to high.
    readonly thinking?: { readonly levels: readonly string[] };
}

export interface CompatEntry {
    readonly name: string;
    readonly prefix: string;
    readonly "base-url": string;
    // Empty when no extra headers are declared; never absent, so render can omit the block outright.
    readonly headers: Record<string, string>;
    readonly keys: readonly { readonly "api-key": string }[];
    readonly models: readonly CompatModel[];
}

// A Gemini API key, as CLIProxyAPI's own `api-keys.gemini` entry instead of a compatibility one. Gemini refuses a tool
// call sent back without the thought signature it came with ("Function call is missing a thought_signature", a 400 on
// every turn's second step), and the compatibility translation drops it; the native one carries it.
export interface GeminiKeyEntry {
    readonly keys: readonly { readonly "api-key": string }[];
    readonly prefix: string;
    readonly "base-url": string;
    readonly headers: Record<string, string>;
    readonly models: readonly CompatModel[];
}

export interface EndpointEntries {
    readonly compat: readonly CompatEntry[];
    readonly gemini: readonly GeminiKeyEntry[];
}

export const NO_ENDPOINTS: EndpointEntries = { compat: [], gemini: [] };

const GEMINI_HOST = "generativelanguage.googleapis.com";

// The key and root of an endpoint that is Google's own Gemini API; undefined for every other server.
const geminiKeyOf = (config: EndpointConfig): { key: string; root: string } | undefined => {
    const base = versionedBase(config.baseUrl);
    const url = URL.canParse(base) ? new URL(base) : undefined;
    const key = config.apiKey ?? "";
    return url?.hostname === GEMINI_HOST && key !== "" ? { key, root: url.origin } : undefined;
};

// Only openai-protocol endpoints ride the translator: anthropic-protocol goes direct, localmodel derives its own entry.
export const translatedEndpoints = (capabilities: readonly Capability[]): { id: string; config: EndpointConfig }[] =>
    capabilities.flatMap((capability) => {
        const config = endpointConfigOf(capability);
        return config !== undefined && config.protocol === "openai" ? [{ id: capability.id, config }] : [];
    });

// Mistral's relay puts the thinking the translator keeps where Mistral takes it, and drops the effort of a model that takes
// none (mistral/mistral-relay.ts); what such a model takes is still said here, so an effort is fitted rather than refused.
// DeepSeek takes both as they are: thinking sent back with its tool calls, and Max above the High the translator stops at.
const compatModel = (config: EndpointConfig, model: Model): CompatModel => {
    const named = { name: model.id, alias: model.id };
    if (!isMistral(config) && !isDeepSeek(config)) {
        return named;
    }
    const levels = isMistral(config) ? mistralLevels(model) : (model.efforts ?? []);
    return { ...named, "is-compat": true, ...(levels.length === 0 ? {} : { thinking: { levels } }) };
};

// One entry per endpoint, models from the live catalog; an endpoint with no known models is still emitted, empty.
// `keys` always holds exactly one entry (possibly empty), CLIProxyAPI's credential pool for the provider.
// A Gemini key with no known models is left out instead: for an empty list CLIProxyAPI serves Google's whole catalog on
// that key under bare ids, where a Google plan's own turns would be billed to it.
export const endpointEntries = async (services: Services): Promise<EndpointEntries> => {
    const endpoints = translatedEndpoints(await services.capabilities.list());
    const entries = await Promise.all(
        endpoints.map(async ({ id, config }): Promise<EndpointEntries> => {
            const catalog = await services.endpointModels.models(id, config).catch((error: unknown) => {
                // Still emitted, empty, so the other endpoints sync; the log is the only trace of why its models vanished.
                services.logger.warn({ err: error, endpoint: id }, "translator: endpoint models could not be read, synced with none");
                return { models: [], default: "" };
            });
            const headers = parseHeaders(config.headers);
            const gemini = geminiKeyOf(config);
            if (gemini !== undefined) {
                // Google lists its models as `models/<id>` and the native route adds that itself, so only the alias keeps it.
                const models = catalog.models.map((model) => ({ name: model.id.replace(/^models\//, ""), alias: model.id }));
                return {
                    compat: [],
                    gemini: models.length === 0 ? [] : [{ keys: [{ "api-key": gemini.key }], prefix: id, "base-url": gemini.root, headers, models }],
                };
            }
            const compat = {
                name: id,
                prefix: id,
                "base-url": mistralRelayBase(services, id, config) ?? versionedBase(config.baseUrl),
                headers,
                keys: [{ "api-key": config.apiKey ?? "" }],
                models: catalog.models.map((model) => compatModel(config, model)),
            };
            return { compat: [compat], gemini: [] };
        }),
    );
    return { compat: entries.flatMap((entry) => entry.compat), gemini: entries.flatMap((entry) => entry.gemini) };
};

// What both kinds of entry end on. `models:` with no items parses as null in YAML; `[]` must be written explicitly.
const headerLines = (headers: Record<string, string>): string[] => {
    const rows = Object.entries(headers).map(([name, value]) => `        ${JSON.stringify(name)}: ${JSON.stringify(value)}`);
    return rows.length === 0 ? [] : ["      headers:", ...rows];
};
const keyLines = (keys: readonly { readonly "api-key": string }[]): string[] => [
    "      keys:",
    ...keys.map((key) => `        - api-key: ${JSON.stringify(key["api-key"])}`),
];
const modelLines = (models: readonly CompatModel[]): string[] => [
    models.length === 0 ? "      models: []" : "      models:",
    ...models.flatMap((model) => [
        `        - name: ${JSON.stringify(model.name)}`,
        `          alias: ${JSON.stringify(model.alias)}`,
        ...(model["is-compat"] === true ? ["          is-compat: true"] : []),
        ...(model.thinking === undefined ? [] : ["          thinking:", `            levels: ${JSON.stringify(model.thinking.levels)}`]),
    ]),
];

// The `api-keys:` block (`openai-compatibility:` and `gemini:`) of the v8 rendered config, or "" when there is nothing
// to serve; values go through JSON.stringify for valid YAML double-quoted scalars.
export const endpointsYaml = (entries: EndpointEntries): string => {
    const compat = entries.compat.flatMap((entry) => [
        `    - name: ${JSON.stringify(entry.name)}`,
        `      prefix: ${JSON.stringify(entry.prefix)}`,
        `      base-url: ${JSON.stringify(entry["base-url"])}`,
        ...headerLines(entry.headers),
        ...keyLines(entry.keys),
        ...modelLines(entry.models),
    ]);
    const gemini = entries.gemini.flatMap((entry) => [
        `    - prefix: ${JSON.stringify(entry.prefix)}`,
        `      base-url: ${JSON.stringify(entry["base-url"])}`,
        ...headerLines(entry.headers),
        ...keyLines(entry.keys),
        ...modelLines(entry.models),
    ]);
    if (compat.length === 0 && gemini.length === 0) {
        return "";
    }
    return [
        "api-keys:",
        ...(compat.length === 0 ? [] : ["  openai-compatibility:", ...compat]),
        ...(gemini.length === 0 ? [] : ["  gemini:", ...gemini]),
    ].join("\n");
};

// How long a proxy that was started may take to listen, and how often it is asked meanwhile.
const LISTENS_WITHIN_MS = 15_000;
const ASKED_AGAIN_MS = 250;

export interface EndpointSyncOptions {
    /** Whether this daemon's proxy was started and has not ended. */
    readonly running?: () => boolean;
    readonly listensWithinMs?: number;
    readonly askedAgainMs?: number;
}

// The push under way to each proxy, and the one that follows it.
const pushes = new WeakMap<Services["cliProxy"], { readonly now: Promise<void>; next?: Promise<void> }>();

// Pushes current entries to a running proxy so a UI change takes effect without a restart; each PUT replaces a whole list
// since the daemon owns every entry. So one goes at a time, and whatever is asked for meanwhile is one more after it: of two
// at once, the one that had read the entries before a change could arrive last and take the change back, as adding an endpoint
// asks twice, once for its models and once as it is kept (2026-12-31).
export const syncEndpointCompat = (services: Services, options: EndpointSyncOptions = {}): Promise<void> => {
    if (services.config.translator.url === "") {
        return Promise.resolve();
    }
    const { cliProxy } = services;
    const push = (): Promise<void> => {
        const now = pushEntries(services, options).finally(() => {
            // Kept while one waits to follow it, so nothing asked for in between starts beside that one.
            if (pushes.get(cliProxy)?.next === undefined) {
                pushes.delete(cliProxy);
            }
        });
        pushes.set(cliProxy, { now });
        return now;
    };
    const under = pushes.get(cliProxy);
    if (under === undefined) {
        return push();
    }
    // Whoever asked for the one under way hears how it failed; this one goes either way.
    under.next ??= under.now.catch(() => undefined).then(push);
    return under.next;
};

// A proxy that is starting read its entries before a change and does not listen yet, so it is asked until it does: given up
// on, an endpoint added in those seconds was unknown to it until its next start (2026-12-31). One that does not run renders
// the same entries as it starts. Best effort beyond that.
const pushEntries = async (
    services: Services,
    { running = () => engineServing("translator") !== undefined, listensWithinMs = LISTENS_WITHIN_MS, askedAgainMs = ASKED_AGAIN_MS }: EndpointSyncOptions,
): Promise<void> => {
    const until = Date.now() + listensWithinMs;
    // allow(product-polling): the proxy is another project's program and says that it listens nowhere but in its own log; asked only while it starts with a change it has not heard, for 15 s at most.
    for (;;) {
        // Read again each time: what changed while it was waited for goes with it.
        const entries = await endpointEntries(services);
        try {
            const response = await services.cliProxy.putEndpoints(entries);
            if (!response.ok) {
                services.logger.warn({ status: response.status, reason: response.reason }, "translator: endpoint sync rejected");
            }
            return;
        } catch (error) {
            if (!running() || Date.now() >= until) {
                services.logger.warn({ err: error }, "translator: endpoint sync could not reach the management api");
                return;
            }
        }
        await sleep(askedAgainMs);
    }
};

// How the running translator takes them: over its management API, whole lists at a time.

export interface EndpointsAnswer {
    readonly ok: boolean;
    readonly status: number;
    // The body of a refusal (CLIProxyAPI's `{"error": …}`): it never carries a key, and it is the only place the cause
    // is named.
    readonly reason?: string;
}

// Enough for the proxy's one-line error; a stray HTML page is cut short of the log.
const REASON_CHARS = 500;

// The proxy keeps each kind of entry in its own list, so both go, one after the other: it saves its config on each. The
// first refusal is the answer, and the other list still went.
export const endpointsPut = (fetchFn: typeof fetch, managementUrl: string, auth: Record<string, string>) => {
    const put = async (list: string, entries: readonly unknown[]): Promise<EndpointsAnswer> => {
        const response = await fetchFn(`${managementUrl}/${list}`, {
            method: "PUT",
            headers: { ...auth, "content-type": "application/json" },
            body: JSON.stringify(entries),
        });
        if (response.ok) {
            return { ok: true, status: response.status };
        }
        // a refusal whose body cannot be read is still answered, by its status alone.
        const reason = (await response.text().catch(() => "")).trim().slice(0, REASON_CHARS);
        return reason === "" ? { ok: false, status: response.status } : { ok: false, status: response.status, reason };
    };
    return async (entries: EndpointEntries): Promise<EndpointsAnswer> => {
        const compat = await put("config/api-keys/openai-compatibility", entries.compat);
        const gemini = await put("config/api-keys/gemini", entries.gemini);
        return compat.ok ? gemini : compat;
    };
};
