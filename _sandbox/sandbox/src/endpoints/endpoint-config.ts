import { DEEPSEEK_ROOT, keyProviderFor } from "@intentic/sandbox-contract/models/key-providers";
import { releaseOf } from "@intentic/sandbox-contract/models/model-order";
import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";

// Reading an endpoint's config, the pure half shared by the model catalog, the translator reconciler, and turn
// credential resolution; one module so a URL meaning one thing to one consumer and another to a second isn't a bug that
// surfaces mid-conversation.

// OpenAI bases include /v1, Anthropic's excludes it; the field takes free text so either pasted form works.
const VERSION_SUFFIX = /\/v\d+$/;
// Versioned already, VERSION_SUFFIX's /v1 and also a pre-release version (`/v1beta`) or Google's OpenAI-compatible
// surface below one (`/v1beta/openai`), where an appended /v1 is a 404.
const VERSIONED_PATH = /\/v\d+(?:(?:alpha|beta)\d*)?(?:\/openai)?$/;
const trimmed = (baseUrl: string): string => baseUrl.trim().replace(/\/+$/, "");

// API root with its version segment, what an OpenAI-compatible client (and CLIProxyAPI's base-url) wants.
export const versionedBase = (baseUrl: string): string => {
    const base = trimmed(baseUrl);
    return VERSIONED_PATH.test(base) ? base : `${base}/v1`;
};

/** An endpoint's address split where its version path starts, so a relay can stand in for the root and keep the path. */
export const endpointAddress = (config: Pick<EndpointConfig, "baseUrl">): { readonly root: string; readonly version: string } => {
    const url = trimmed(config.baseUrl);
    const version = VERSIONED_PATH.exec(url)?.[0] ?? "";
    return { root: url.slice(0, url.length - version.length), version };
};

// API root without it, what ANTHROPIC_BASE_URL wants, since the harness appends /v1/messages itself.
export const unversionedBase = (baseUrl: string): string => trimmed(baseUrl).replace(VERSION_SUFFIX, "");

// Exact vendor addresses only. A gateway serving DeepSeek model ids still uses that gateway's protocols and key.
export const isDeepSeek = (config: EndpointConfig): boolean => config.protocol === "openai" && keyProviderFor(config.baseUrl)?.id === "deepseek";

// Mistral's own API, on any of its hosts: it validates requests strictly and writes thinking its own way (mistral/).
export const isMistral = (config: Pick<EndpointConfig, "baseUrl" | "protocol">): boolean =>
    config.protocol === "openai" && keyProviderFor(config.baseUrl)?.id === "mistral";

// The root Claude Code appends /v1/messages to: the endpoint's own, except DeepSeek's, which has a path for that protocol
// (api-docs.deepseek.com/quick_start/agent_integrations/claude_code). A runner's requests go there from here too.
export const messagesRoot = (config: EndpointConfig): string => (isDeepSeek(config) ? `${DEEPSEEK_ROOT}/anthropic` : unversionedBase(config.baseUrl));

/** Whether an endpoint is OpenRouter, whose API has more than OpenAI's shape: kinds in its list, and its own for pictures. */
export const isOpenRouter = (config: Pick<EndpointConfig, "baseUrl">): boolean => new URL(versionedBase(config.baseUrl)).hostname === "openrouter.ai";

// Pasted Name: value lines; blank/# lines and colon-less lines are skipped rather than rejected. Only the first colon
// splits, so a URL value keeps its own.
export const parseHeaders = (headers: string | undefined): Record<string, string> => {
    const parsed: Record<string, string> = {};
    for (const line of (headers ?? "").split("\n")) {
        const text = line.trim();
        if (text === "" || text.startsWith("#")) {
            continue;
        }
        const separator = text.indexOf(":");
        if (separator <= 0) {
            continue;
        }
        parsed[text.slice(0, separator).trim()] = text.slice(separator + 1).trim();
    }
    return parsed;
};

// Each protocol's own auth scheme (bearer vs x-api-key+version), since the wrong one 401s with nothing to point at. A
// missing key is ordinary, not a warning: it just goes out unauthenticated.
const endpointAuthHeaders = (config: EndpointConfig): Record<string, string> => {
    const key = config.apiKey ?? "";
    if (config.protocol === "anthropic") {
        return { "anthropic-version": "2023-06-01", ...(key === "" ? {} : { "x-api-key": key }) };
    }
    return key === "" ? {} : { authorization: `Bearer ${key}` };
};

// Protocol auth first, then the user's own header block, last so a gateway needing non-standard auth can override it.
export const endpointHeaders = (config: EndpointConfig): Record<string, string> => ({
    ...endpointAuthHeaders(config),
    ...parseHeaders(config.headers),
});

/**
 * What signs a Claude Code turn in to an Anthropic endpoint: one bearer, and the owner's other headers. An `Authorization:
 * Bearer` among those is the bearer, over the key, since the CLI sends its own token in place of a header by that name.
 * Empty is an endpoint that asks for none, as a model server on one's own computer does.
 */
export const anthropicSignIn = (config: Pick<EndpointConfig, "apiKey" | "headers">): { readonly token: string; readonly headers: Readonly<Record<string, string>> } => {
    const headers = parseHeaders(config.headers);
    const name = Object.keys(headers).find((key) => key.toLowerCase() === "authorization");
    const bearer = name === undefined ? undefined : /^bearer\s+(\S.*)$/i.exec(headers[name] ?? "")?.[1];
    if (name === undefined || bearer === undefined) {
        return { token: config.apiKey ?? "", headers };
    }
    const { [name]: _bearer, ...others } = headers;
    return { token: bearer, headers: others };
};

/**
 * Wire traits an Anthropic Messages client cannot guess for a custom-configured Claude model, read from its id:
 * - Claude 4.6+ / 5.x take adaptive thinking (`thinking: { type: "adaptive" }` + `output_config.effort`), and 4.7+ / 5.x
 *   reject legacy `thinking: { type: "enabled" }` and `temperature` outright.
 * - Claude 4.5 and older only take legacy budget-based thinking (`thinking: { type: "enabled", budget_tokens }`).
 */
export interface ClaudeAnthropicTraits {
    readonly adaptive: boolean;
    readonly noTemperature: boolean;
    readonly extraEfforts: readonly ("xhigh" | "max")[];
}

// Strip a gateway/region prefix (`anthropic/…`, `us.anthropic.…`) and trailing qualifiers (`[1m]`, `@date`, `:0`).
const claudeModelId = (id: string): string | undefined => {
    const tail = (id.split("/").at(-1) ?? id).toLowerCase().replace(/^(?:(?:us|eu|ap|global)\.)?anthropic\./, "");
    const bare = tail.replace(/(?:\[[^\]]*\]|@.*|:.*)$/, "");
    return bare.startsWith("claude-") ? bare : undefined;
};

const versionAtOrPast = (version: readonly number[], floor: readonly number[]): boolean => {
    for (let index = 0; index < Math.max(version.length, floor.length); index += 1) {
        const diff = (version[index] ?? 0) - (floor[index] ?? 0);
        if (diff !== 0) {
            return diff > 0;
        }
    }
    return true;
};

const ADAPTIVE_MIN_VERSION = [4, 6] as const;
const MODERN_CLAUDE_MIN_VERSION = [4, 7] as const;

/** Wire traits for a Claude model id on Anthropic Messages, or undefined for any non-Claude model. */
export const claudeAnthropicTraits = (id: string): ClaudeAnthropicTraits | undefined => {
    const bare = claudeModelId(id);
    if (bare === undefined) {
        return undefined;
    }
    const { version } = releaseOf(bare);
    // Unversioned Claude ids (aliases and named previews like claude-mythos-preview) are current adaptive models.
    if (version.length === 0 || versionAtOrPast(version, MODERN_CLAUDE_MIN_VERSION)) {
        return { adaptive: true, noTemperature: true, extraEfforts: ["xhigh", "max"] };
    }
    if (versionAtOrPast(version, ADAPTIVE_MIN_VERSION)) {
        return { adaptive: true, noTemperature: false, extraEfforts: ["max"] };
    }
    return { adaptive: false, noTemperature: false, extraEfforts: [] };
};
