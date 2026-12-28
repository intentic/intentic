import { HARNESS_PROFILE_SETTINGS, type HarnessProfile, isLocalModelServer, LEAN_MINIMUM_WINDOW } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { profileEfforts, type ResolvedReasoning, type TemplateArgs, templateArgsToSend } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { z } from "zod";
import { LOCAL_FIRST_TOKEN_MS } from "../../agent/run/decide/turn-timeouts.js";
import { claudeAnthropicTraits, endpointHeaders, isMistral, parseHeaders, unversionedBase, versionedBase } from "../../endpoints/endpoint-config.js";
import { mistralLevels } from "../../endpoints/mistral/mistral-models.js";
import { opt } from "../../opt.js";

/* A TURN'S PI, STRAIGHT AT THE ENDPOINT (2026-12-05).

   Every local-model turn one sandbox's ledger held went out on the Claude Code loop through the translator: 36k to 49k
   tokens of opening prompt, every tool schema eager, a model id the translator lost on the way (`unknown provider for
   model qwen-3-8//work/…gguf`), schemas llama.cpp's grammar refused. All nine failed or were cancelled. A lean turn
   runs on Pi instead, which owns its loop with four tools, and Pi is pointed at the endpoint itself: the model id goes
   out as the server lists it, in the request the server's own protocol takes.

   What Pi is told lives in a config directory of the turn's own (PI_CODING_AGENT_DIR, pi-rpc.ts), never the owner's
   ~/.pi: one provider, `intentic`, holding the one model the turn runs, and the settings a small window and a slow
   server need. Rendered here from what the daemon already knows: the endpoint card, the model's catalog row (its
   probed window, its declared reasoning profile, endpoint-reasoning.ts) and which program serves it. Pure but for
   piServerOf, which asks a local server whether it is llama.cpp. */

/** The provider every endpoint turn's Pi is given, whatever the endpoint is called: never one of Pi's own built-ins. */
export const PI_ENDPOINT_PROVIDER = "intentic";

/**
 * The program serving the model, as far as it changes the request: Ollama and LM Studio (the catalog row's `servedBy`),
 * llama.cpp (the sandbox's own llama-server, or a server answering its /props), any other server on this machine or
 * its network (vLLM, SGLang), or a hosted API, whose quirks Pi already detects from its URL.
 */
export type PiServerKind = "ollama" | "lmstudio" | "llamacpp" | "local" | "hosted";

export interface PiServer {
    readonly kind: PiServerKind;
    /** llama.cpp only: the loaded chat template takes `enable_thinking` (Qwen's), as Pi's own llama.cpp provider reads it. */
    readonly templateThinking?: boolean;
}

export interface PiEndpointTurn {
    readonly config: Pick<EndpointConfig, "baseUrl" | "protocol" | "apiKey" | "headers">;
    readonly row: Pick<Model, "id" | "label" | "contextWindow" | "badges" | "reasoning" | "acceptsImages" | "efforts" | "foldedInto">;
    readonly server: PiServer;
    /** The turn's harness profile; absent is the full one. */
    readonly profile?: HarnessProfile | undefined;
    /** Local timeouts (decide/turn-timeouts.ts): a first token may take LOCAL_FIRST_TOKEN_MS. */
    readonly timeouts?: "local" | undefined;
}

// What a keyless server is sent: Pi lists a model only once its provider has a key, and a server with none ignores it.
const NO_KEY = "intentic-no-key";

/**
 * A value as Pi reads a literal in models.json (resolve-config-value.ts): `$NAME` is an environment variable there and a
 * leading `!` runs a command, so every `$` is doubled and a leading `!` written `$!`. An endpoint key or header is the
 * owner's text, never a command line.
 */
export const piLiteral = (value: string): string => {
    // A replacer function, since `$$` in a replacement string is itself one `$`.
    const dollars = value.replaceAll("$", () => "$$");
    return dollars.startsWith("!") ? `$${dollars}` : dollars;
};

// The flags every OpenAI-compatible server on the owner's own hardware needs, said outright rather than left to Pi's
// detection from a URL that names no vendor: no developer role, no `reasoning_effort` or `store` fields, and the output
// cap in `max_tokens`, which Ollama, LM Studio, vLLM and SGLang all read.
const LOCAL_COMPAT = { supportsDeveloperRole: false, supportsReasoningEffort: false, supportsStore: false, maxTokensField: "max_tokens" } as const;

// llama.cpp as Pi's own llama.cpp provider describes it (extensions/llama/provider.ts): the same, with usage in the
// stream and no `strict` on a tool, which its grammar would have to compile.
const LLAMACPP_COMPAT = { ...LOCAL_COMPAT, supportsUsageInStreaming: true, supportsStrictMode: false } as const;

// Pi's thinking levels past `off`, the names it maps to what a server is sent.
const PI_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

// What Pi's llama.cpp provider maps a Qwen-style template's levels to: thinking is on or off, so one level stands for on.
const TEMPLATE_THINKING_LEVELS = { off: "off", minimal: null, low: null, medium: "medium", high: null, xhigh: null } as const;

// Template arguments Pi's own `chat-template` kwargs can carry: scalars, each sent as it is.
const ScalarKwargsSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));

// How the declared template arguments travel: not at all, as Pi's kwargs, or whole in every request's body.
type KwargsRoute =
    | { readonly via: "none" }
    | { readonly via: "chat-template"; readonly kwargs: z.infer<typeof ScalarKwargsSchema> }
    | { readonly via: "body"; readonly kwargs: TemplateArgs };

// As Pi's kwargs where every value is a scalar and no effort list asks for `reasoning_effort` beside them (Pi's
// `chat-template` format sends none); otherwise whole, in the body.
const kwargsRoute = (profile: ResolvedReasoning | undefined, efforts: readonly string[]): KwargsRoute => {
    const kwargs = templateArgsToSend(profile);
    if (kwargs === undefined) {
        return { via: "none" };
    }
    const scalars = ScalarKwargsSchema.safeParse(kwargs);
    return scalars.success && efforts.length === 0 ? { via: "chat-template", kwargs: scalars.data } : { via: "body", kwargs };
};

// Pi requires an explicit mapping for Max. Keep the model's published levels unless the endpoint overrides them.
const effortsOf = (row: PiEndpointTurn["row"]): readonly string[] => profileEfforts(row.reasoning, "pi") ?? row.efforts ?? [];

// Whether `reasoning_effort` is sent, where the profile says: never under omit, always for a declared list.
const effortSent = (profile: ResolvedReasoning | undefined, efforts: readonly string[]): boolean | undefined => {
    if (profile?.mode === "omit") {
        return false;
    }
    return efforts.length > 0 ? true : undefined;
};

// Pi's thinking format: its `chat-template` one for the declared kwargs, a Qwen-style llama.cpp template's own where
// nothing is declared, else Pi's detection.
const thinkingFormatOf = (route: KwargsRoute, templated: boolean): "chat-template" | "qwen-chat-template" | undefined => {
    if (route.via === "chat-template") {
        return "chat-template";
    }
    return route.via === "none" && templated ? "qwen-chat-template" : undefined;
};

// What each Pi level is sent as: a declared list's own names, every other level unsupported, so Pi clamps to them; or a
// Qwen template's on and off.
const levelsOf = (efforts: readonly string[], format: ReturnType<typeof thinkingFormatOf>) => {
    if (efforts.length > 0) {
        return Object.fromEntries(PI_LEVELS.map((level) => [level, efforts.includes(level) ? level : null]));
    }
    return format === "qwen-chat-template" ? TEMPLATE_THINKING_LEVELS : undefined;
};

type ChatTemplateKwarg = z.infer<typeof ScalarKwargsSchema>[string] | { readonly $var: "thinking.enabled" };

interface PiCompat {
    readonly supportsDeveloperRole?: boolean;
    readonly supportsReasoningEffort?: boolean;
    readonly supportsStore?: boolean;
    readonly maxTokensField?: "max_tokens";
    readonly supportsUsageInStreaming?: boolean;
    readonly supportsStrictMode?: boolean;
    readonly thinkingFormat?: "chat-template" | "qwen-chat-template";
    readonly chatTemplateKwargs?: Readonly<Record<string, ChatTemplateKwarg>>;
    readonly supportsLongCacheRetention?: boolean;
    readonly supportsEagerToolInputStreaming?: boolean;
    readonly supportsCacheControlOnTools?: boolean;
    readonly forceAdaptiveThinking?: boolean;
    readonly supportsTemperature?: boolean;
}

interface PiReasoningFields {
    readonly reasoning: boolean;
    readonly thinkingLevelMap?: Record<string, string | null>;
    readonly samplingParams?: { readonly chat_template_kwargs: TemplateArgs };
    readonly compat: PiCompat;
}

// The model's reasoning fields from the endpoint's declared profile (endpoint-reasoning.ts), through Pi's compat:
// - `omit` sends no effort: no `reasoning_effort`, whatever Pi's thinking level.
// - `allowedEfforts` sends those as `reasoning_effort`, every other level marked unsupported.
// - `thinking` and `templateArgs` ride the request as `chat_template_kwargs` (kwargsRoute). As Pi's kwargs, Pi's thinking
//   level still drives a Qwen template's `enable_thinking` where the profile leaves it unsaid.
// - With nothing declared, a llama.cpp template that takes `enable_thinking` is driven as Pi's llama.cpp provider drives
//   it, and a hosted model the catalog badges as reasoning is told it reasons; Pi detects the rest from the URL.
const reasoningFields = ({ row, server }: PiEndpointTurn): PiReasoningFields => {
    const profile = row.reasoning;
    const efforts = effortsOf(row);
    const route = kwargsRoute(profile, efforts);
    const templated = server.kind === "llamacpp" && server.templateThinking === true;
    const format = thinkingFormatOf(route, templated);
    const thinkingVar = templated && profile?.thinking === undefined ? { enable_thinking: { $var: "thinking.enabled" as const } } : undefined;
    return {
        reasoning: efforts.length > 0 || format !== undefined || (profile?.mode !== "omit" && row.badges?.includes("reasoning") === true),
        ...opt("thinkingLevelMap", levelsOf(efforts, format)),
        ...opt("samplingParams", route.via === "body" ? { chat_template_kwargs: route.kwargs } : undefined),
        compat: {
            ...opt("supportsReasoningEffort", effortSent(profile, efforts)),
            ...opt("thinkingFormat", format),
            ...opt("chatTemplateKwargs", route.via === "chat-template" ? { ...thinkingVar, ...route.kwargs } : undefined),
        },
    };
};

// The server's own flags, beneath the reasoning ones.
const serverCompat = (server: PiServer, protocol: EndpointConfig["protocol"]): PiCompat => {
    if (server.kind === "hosted") {
        return {};
    }
    if (protocol === "anthropic") {
        // A local server speaking Messages knows neither long cache lifetimes nor per-tool streaming fields.
        return { supportsLongCacheRetention: false, supportsEagerToolInputStreaming: false, supportsCacheControlOnTools: false };
    }
    return server.kind === "llamacpp" ? LLAMACPP_COMPAT : LOCAL_COMPAT;
};

// The window Pi measures the turn against: the row's, else for a lean turn the smallest one it is sent to, so a window
// nothing published is not taken for Pi's default 128k. Absent leaves Pi's default. A hosted provider is never given the
// floor: its models' windows are far larger, and a 32k guess with a quarter reserved stopped every reply at one token.
const windowOf = (turn: PiEndpointTurn): number | undefined =>
    turn.row.contextWindow ?? (turn.profile === "lean" && turn.server.kind !== "hosted" ? LEAN_MINIMUM_WINDOW : undefined);

// Anthropic Messages reasoning and compat flags:
// - Every Claude model on a hosted Messages endpoint thinks; nothing badges it, so absent a declared profile (or `omit`)
//   it is told so.
// - Claude 4.6+ / 5.x models take adaptive thinking (`thinking: { type: "adaptive" }` + `output_config.effort`), and
//   4.7+ / 5.x reject `thinking: { type: "enabled" }` and `temperature` outright. Because Pi mounts the endpoint under a
//   custom provider (`intentic`), none of Pi's built-in Anthropic catalog metadata applies unless declared here.
const anthropicFields = (turn: PiEndpointTurn): PiReasoningFields => {
    const { row, server } = turn;
    const profile = row.reasoning;
    const claude = claudeAnthropicTraits(row.id);
    const hosted = server.kind === "hosted" && claude !== undefined;
    const efforts = effortsOf(row);
    const reasoning =
        profile?.thinking ??
        (profile?.mode === "omit" ? false : efforts.length > 0 || row.badges?.includes("reasoning") === true || hosted);
    const adaptive = reasoning && claude?.adaptive === true;
    const thinkingLevelMap =
        efforts.length > 0
            ? levelsOf(efforts, undefined)
            : adaptive && claude.extraEfforts.length > 0
              ? Object.fromEntries(claude.extraEfforts.map((level) => [level, level]))
              : undefined;
    return {
        reasoning,
        ...opt("thinkingLevelMap", thinkingLevelMap),
        compat: {
            ...opt("forceAdaptiveThinking", adaptive ? true : undefined),
            ...opt("supportsTemperature", claude?.noTemperature === true ? false : undefined),
        },
    };
};

// Mistral's own protocol in Pi, which refuses a turn on Pi's Chat Completions one (`store`, a 422) and replays thinking
// only here. Pi sends each level as the map says, `off` included, and with no map it asks for a retired `prompt_mode`: a
// model with no known levels is told it does not reason, and thinks at Mistral's default.
const mistralFields = ({ row }: PiEndpointTurn): PiReasoningFields => {
    const profile = row.reasoning;
    const levels = profileEfforts(profile, "pi") ?? mistralLevels(row);
    const reasoning = levels.length > 0 && profile?.mode !== "omit";
    return {
        reasoning,
        ...opt("thinkingLevelMap", reasoning ? { off: levels.includes("none") ? "none" : null, ...levelsOf(levels, undefined) } : undefined),
        compat: {},
    };
};

// How Pi speaks to the endpoint. Only OpenAI's Chat Completions takes the base with its version path; the other two
// clients add their own.
const dialectOf = (turn: PiEndpointTurn): { readonly api: string; readonly baseUrl: string; readonly fields: PiReasoningFields } => {
    const { config } = turn;
    if (config.protocol === "anthropic") {
        return { api: "anthropic-messages", baseUrl: unversionedBase(config.baseUrl), fields: anthropicFields(turn) };
    }
    return isMistral(config)
        ? { api: "mistral-conversations", baseUrl: unversionedBase(config.baseUrl), fields: mistralFields(turn) }
        : { api: "openai-completions", baseUrl: versionedBase(config.baseUrl), fields: reasoningFields(turn) };
};

// The share of the window kept free for the reply, at which Pi compacts (`reserveTokens`): the profile's own trigger
// (lean compacts at 75%), else a quarter.
const reserveShare = (profile: HarnessProfile | undefined): number => 1 - (HARNESS_PROFILE_SETTINGS[profile ?? "strong"].compactAt ?? 0.75);

// Pi's own defaults, which a large window keeps (settings-defaults.ts).
const PI_RESERVE_TOKENS = 16_384;
const PI_KEEP_RECENT_TOKENS = 20_000;

// What Pi keeps of the conversation verbatim when it compacts, as a share of the window.
const KEEP_RECENT_SHARE = 0.2;

/** Compaction scaled to the window: free room for a reply at the profile's trigger, and at most a fifth kept verbatim. */
export const piCompaction = (window: number, profile: HarnessProfile | undefined) => {
    const share = Math.round(window * reserveShare(profile));
    return {
        enabled: true,
        reserveTokens: HARNESS_PROFILE_SETTINGS[profile ?? "strong"].compactAt === undefined ? Math.min(PI_RESERVE_TOKENS, share) : share,
        keepRecentTokens: Math.min(PI_KEEP_RECENT_TOKENS, Math.floor(window * KEEP_RECENT_SHARE)),
    };
};

/** models.json for the turn: the endpoint as Pi's one custom provider, holding the one model the turn runs. */
export const piModelsJson = (turn: PiEndpointTurn) => {
    const { config, row, server } = turn;
    const window = windowOf(turn);
    const headers = Object.entries(parseHeaders(config.headers)).map(([name, value]) => [name, piLiteral(value)] as const);
    const { api, baseUrl, fields } = dialectOf(turn);
    const compat: PiCompat = { ...serverCompat(server, config.protocol), ...fields.compat };
    return {
        providers: {
            [PI_ENDPOINT_PROVIDER]: {
                baseUrl,
                api,
                apiKey: piLiteral(config.apiKey === undefined || config.apiKey === "" ? NO_KEY : config.apiKey),
                ...opt("headers", headers.length === 0 ? undefined : Object.fromEntries(headers)),
                models: [
                    {
                        id: row.id,
                        name: row.label,
                        ...fields,
                        compat,
                        input: row.acceptsImages === true ? ["text", "image"] : ["text"],
                        ...opt("contextWindow", window),
                        // What a reply may take: the room compaction keeps free, which Pi clamps further to what is left.
                        ...opt("maxTokens", window === undefined ? undefined : Math.round(window * reserveShare(turn.profile))),
                    },
                ],
            },
        },
    };
};

/**
 * settings.json for the turn: Pi starts on the endpoint's model, says nothing at startup, warms no cache (each warming
 * is a request a one-slot server queues ahead of the turn's own), trusts no project, compacts within the window, and on
 * local timeouts waits as long for a first token as every other loop does (LOCAL_FIRST_TOKEN_MS). The retry policy
 * itself is the daemon's watchdog's (turn-watchdog.ts); Pi keeps its own three tries inside it.
 */
export const piSettingsJson = (turn: PiEndpointTurn) => {
    const window = windowOf(turn);
    return {
        defaultProvider: PI_ENDPOINT_PROVIDER,
        defaultModel: turn.row.id,
        quietStartup: true,
        cacheWarming: "off",
        enableAnalytics: false,
        defaultProjectTrust: "never",
        ...opt("compaction", window === undefined ? undefined : piCompaction(window, turn.profile)),
        ...opt("httpIdleTimeoutMs", turn.timeouts === "local" ? LOCAL_FIRST_TOKEN_MS : undefined),
        ...opt("retry", turn.timeouts === "local" ? { provider: { timeoutMs: LOCAL_FIRST_TOKEN_MS } } : undefined),
    };
};

/** Both files, as the spawner writes them into the turn's own config directory (pi-rpc.ts PiLaunch.agentDir). */
export const piEndpointFiles = (turn: PiEndpointTurn) => ({ models: piModelsJson(turn), settings: piSettingsJson(turn) });
export type PiAgentDir = ReturnType<typeof piEndpointFiles>;

// llama-server's /props, as far as the template reads it.
const PropsSchema = z.object({ chat_template: z.string().optional(), default_generation_settings: z.unknown().optional() });

// Short: a server on this machine answers in milliseconds, and one that does not is simply not llama.cpp.
const PROPS_TIMEOUT_MS = 1_500;

/**
 * Which program serves the model. The catalog row says Ollama or LM Studio where their own API answered; the sandbox's
 * own llama-server is llama.cpp; any other server on this machine or its network is asked for llama-server's /props,
 * which also says whether its chat template takes `enable_thinking`. A hosted API is never asked.
 */
export const piServerOf = async (
    config: EndpointConfig,
    row: Pick<Model, "servedBy">,
    managed: boolean,
    fetchImpl: typeof fetch = fetch,
): Promise<PiServer> => {
    if (row.servedBy !== undefined) {
        return { kind: row.servedBy };
    }
    const local = managed || isLocalModelServer(config.baseUrl);
    if (!local || config.protocol === "anthropic") {
        return { kind: local ? "local" : "hosted" };
    }
    const response = await fetchImpl(`${unversionedBase(config.baseUrl)}/props`, {
        headers: endpointHeaders(config),
        signal: AbortSignal.timeout(PROPS_TIMEOUT_MS),
        // /props is llama-server's alone; a server without it, or one that does not answer in time, is some other local server.
    }).catch(() => undefined);
    // a body that is not JSON is no llama-server's /props.
    const props = response?.ok === true ? PropsSchema.safeParse(await response.json().catch(() => undefined)) : undefined;
    if (props?.success !== true || (props.data.chat_template === undefined && props.data.default_generation_settings === undefined)) {
        return { kind: managed ? "llamacpp" : "local" };
    }
    return { kind: "llamacpp", templateThinking: props.data.chat_template?.includes("enable_thinking") === true };
};
