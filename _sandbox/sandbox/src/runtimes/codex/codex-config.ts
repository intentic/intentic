import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CodexCredential, CodexHostedProvider, TurnSpec } from "../../agent/providers/agent-request.js";
import { LOCAL_FIRST_TOKEN_MS } from "../../agent/run/decide/turn-timeouts.js";
import { opt } from "../../opt.js";
import type { CodexTurn } from "./codex-app-server.js";

// Codex CLI config for the sandbox's single CODEX_HOME. Every turn authenticates via the bundled translator on the
// subscription, or the container's OPENAI_API_KEY with no translator. Writes config.toml: privacy hardening, plus a
// translator model_provider (CODEX_API_KEY bearer, no websockets).

/** The daemon's own environment for a Codex process, less CODEX_API_KEY: only a turn that resolves a codexEndpoint sets it, or
 *  a daemon-side bearer would decide a native account's turn or catalog. */
export const codexBaseEnv = (): Record<string, string> =>
    Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && entry[0] !== "CODEX_API_KEY"));

// Privacy hardening: analytics, feedback, and the startup update probe (image-pinned CLI) have no env var, only
// config.toml keys at $CODEX_HOME.
const privacyConfig = (translatorSelected: boolean): string =>
    [
        `check_for_update_on_startup = false`,
        // Default provider for every turn; a per-turn adapter override still wins (codex-agent.ts).
        ...(translatorSelected ? [`model_provider = "translator"`] : []),
        ``,
        `[analytics]`,
        `enabled = false`,
        ``,
        `[feedback]`,
        `enabled = false`,
        ``,
        `[otel]`,
        `metrics_exporter = "none"`,
    ].join("\n");

// translator model_provider block: Responses wire format at the translator's endpoint, authed by a fixed bearer
// (CODEX_API_KEY) that never rotates, so nothing races the translator's own refresh.
const translatorProviderBlock = (translatorUrl: string): string =>
    [
        ``,
        `[model_providers.translator]`,
        `name = "translator"`,
        `base_url = "${translatorUrl.replace(/\/$/, "")}/v1"`,
        `wire_api = "responses"`,
        `env_key = "CODEX_API_KEY"`,
        `supports_websockets = false`,
    ].join("\n");

// Full config.toml for the codex home. translatorUrl empty means no translator baked; Codex uses its default OpenAI
// provider on OPENAI_API_KEY.
const codexConfigToml = (translatorUrl: string): string =>
    `${privacyConfig(translatorUrl !== "")}${translatorUrl !== "" ? translatorProviderBlock(translatorUrl) : ""}\n`;

// Writes the codex home's config.toml, overwriting whole: the daemon owns this one home, so it's always current; no
// per-account homes.
export const writeCodexConfig = async (home: string, translatorUrl: string): Promise<void> => {
    await mkdir(home, { recursive: true });
    await writeFile(join(home, "config.toml"), codexConfigToml(translatorUrl), { mode: 0o600 });
};

// The provider blocks a turn on a URL the daemon names rides, said per thread over the home's config.toml (codex-agent.ts).
const translatorProvider = (baseUrl: string): Pick<CodexTurn, "modelProvider" | "config"> => ({
    modelProvider: "translator",
    config: {
        "model_providers.translator": {
            name: "translator",
            base_url: `${baseUrl.replace(/\/$/, "")}/v1`,
            wire_api: "responses",
            env_key: "CODEX_API_KEY",
            // Non-secret marker Codex's image extension expects; the translator drops it and authenticates itself.
            http_headers: { "x-openai-actor-authorization": "intentic" },
            supports_websockets: false,
        },
    },
});

// Another provider's route as its own provider block (codex-endpoint `hosted`): the same Responses wire and bearer seam as
// the translator's, with what Codex can't know of a model outside OpenAI's catalog said per thread. Its window, where
// the route's catalog publishes one (else Codex assumes 272k, and compacts by that; more than that takes a model row of its
// own, startup/codex-model-row.ts); hosted web search and image
// generation off, since only OpenAI serves those tools and every other provider refuses a request naming them. A custom
// provider is never OpenAI's own, so Codex compacts a long thread locally rather than through OpenAI's endpoint. On a
// local server's timeouts (TurnSpec.timeouts) its stream may stay silent as long as such a server reads a prompt
// (decide/turn-timeouts.ts), where Codex's own idle limit is five minutes; Codex sets none on the wait for the response's
// headers, which the translator holds until the first token.
const hostedProvider = (
    baseUrl: string,
    hosted: CodexHostedProvider,
    timeouts: TurnSpec["timeouts"],
): Pick<CodexTurn, "modelProvider" | "config"> => ({
    modelProvider: hosted.id,
    config: {
        [`model_providers.${hosted.id}`]: {
            name: hosted.id,
            base_url: `${baseUrl.replace(/\/$/, "")}${hosted.path}`,
            wire_api: "responses",
            env_key: "CODEX_API_KEY",
            ...opt("http_headers", hosted.headers === undefined ? undefined : { ...hosted.headers }),
            supports_websockets: false,
            ...opt("stream_idle_timeout_ms", timeouts === "local" ? LOCAL_FIRST_TOKEN_MS : undefined),
        },
        web_search: "disabled",
        "features.image_generation": false,
        ...opt("model_context_window", hosted.contextWindow),
    },
});

// The provider block a turn on a URL the daemon names rides: the translator's for the ChatGPT plan, else the route's own.
export const endpointProvider = (
    credential: Extract<CodexCredential, { kind: "codex-endpoint" }>,
    timeouts: TurnSpec["timeouts"],
): Pick<CodexTurn, "modelProvider" | "config"> =>
    credential.hosted === undefined ? translatorProvider(credential.baseUrl) : hostedProvider(credential.baseUrl, credential.hosted, timeouts);
