import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { endpointIdOf, loopsOf } from "@intentic/sandbox-contract/models/agent-catalog";
import type { FleetCapacity } from "@intentic/sandbox-contract/models/plan-pools";
import { providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import { ensureFreshToken } from "./claude/claude-credentials.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { claudePickModel, unnamedPlacement } from "./accounts/placement.js";
import { goneAccountMessage, resolveRoute, type RouteResult } from "./routes/model-routes.js";
import type { HarnessCredential } from "./agent-request.js";
import { containerKeyEnv } from "../../seams/sealed-env.js";
import { anthropicUpstream, isAnthropicApi } from "../../privacy/harness-route.js";
import { windowEnv } from "./routes/cli-window.js";
import { claudeCodeSetup } from "./routes/glm-models.js";

// What authenticates a Claude Code harness turn, per provider. Two mutually exclusive shapes: `claude` carries the
// account's Anthropic OAuth; other providers carry a translator endpoint, bearer and explicit model. A refusal is a
// returned value, not a throw; `code` is the machine-readable discriminator.

export interface HarnessEndpoint {
    readonly baseUrl: string;
    // Empty where the owner's endpoint has no key (`NO_KEY`).
    readonly authToken: string;
    // What the owner's endpoint is sent besides, by their card.
    readonly headers?: Readonly<Record<string, string>>;
    // Required: a routed provider has no account default to fall back to, unlike native Claude.
    readonly model: string;
    // What the model takes in one request on the plan it is served from, where that is known. Not set for an endpoint the
    // owner configured: the turn's harness profile says that one (run/decide/profile-loop.ts).
    readonly contextWindow?: number;
}

// Whose allowance a turn spends and what's left of it; the harness misreports this for a routed turn. `capacity` is
// bound to the resolved model since some vendors meter models separately. Absent means a native Claude turn.
export interface TurnAllowance {
    readonly vendor: string;
    // Left out by a minted key's route, whose vendor is asked itself when it refuses (frames/asked-refusal.ts): its own words
    // tell a spent plan from a model the plan lacks and from a dead key, which no reading does.
    readonly capacity?: () => Promise<FleetCapacity>;
}

export interface HarnessCredentials {
    readonly oauthToken?: string;
    readonly endpoint?: HarnessEndpoint;
    // Which stored account answered; undefined for the container-env or translator-subscription credential.
    readonly account?: string;
    // Set only on a routed turn; a native Claude turn leaves it absent and reports for itself.
    readonly allowance?: TurnAllowance;
}

// A custom endpoint serves exactly one model, so every alias the harness resolves (opus/sonnet/haiku, subagent, Task
// tool default) must map to it, including resolvers the caller never invokes directly.
const routedModelEnv = (model: string): Record<string, string> => ({
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    // Pre-tier name for the same slot, still read by parts of the CLI that predate the trio above.
    ANTHROPIC_SMALL_FAST_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
});

const routedEnv = (credential: Extract<HarnessCredential, { readonly kind: "routed" }>, model: string): Record<string, string> => {
    const setup = claudeCodeSetup(credential.baseUrl, model);
    return { ...routedModelEnv(setup.model), ...windowEnv(credential.contextWindow), ...setup.env };
};

/** The turn's model as the CLI is given it: its own id, but for a vendor whose guide spells it otherwise. */
export const cliModelOf = (credential: HarnessCredential, model: string | undefined): string | undefined =>
    credential.kind === "routed" && model !== undefined ? claudeCodeSetup(credential.baseUrl, model).model : model;

// The CLI's own form for them: a `Name: value` on each line.
const headersEnv = (headers: Readonly<Record<string, string>> | undefined): Record<string, string> =>
    headers === undefined
        ? {}
        : {
              ANTHROPIC_CUSTOM_HEADERS: Object.entries(headers)
                  .map(([name, value]) => `${name}: ${value}`)
                  .join("\n"),
          };

// Where a native Claude turn sends: the shield's gateway, else the gateway standing the account's current token in for
// this one (`relay`), else Anthropic itself. Sent to the relay in Anthropic's place, the CLI is told it still talks to
// Anthropic's API, since it holds back what it offers only there for any other base URL: measured on CLI 0.3.337, four
// of its betas (prompt-caching-scope, tool-provenance, thinking-binding-controls, cache-diagnosis) and every
// first-party-only default. The shield's gateway is left as the CLI reads it, which is how shielded turns have run.
const claudeBaseEnv = (credential: Extract<HarnessCredential, { readonly kind: "claude-oauth" }>) => {
    if (credential.gateway !== undefined) {
        return { ANTHROPIC_BASE_URL: credential.gateway };
    }
    if (credential.relay !== undefined) {
        return { ANTHROPIC_BASE_URL: credential.relay, ...opt("_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL", isAnthropicApi(anthropicUpstream()) ? "1" : undefined) };
    }
    return {};
};

// Sent where an endpoint has no key. The CLI asks nothing of a server until it holds a token, and ends the turn "Not logged
// in" instead (CLI 0.3.358), while a server that wants none, as Ollama and LM Studio do not, ignores this one. One that
// does want a key refuses it in its own words.
const NO_KEY = "none";

// What each credential puts in the harness's env. A custom endpoint gets its own bearer and never the subscription OAuth,
// so it can't leave for a foreign endpoint; `model` only takes effect alongside a custom endpoint.
const credentialEnv = (credential: HarnessCredential, model: string | undefined): Record<string, string> => {
    switch (credential.kind) {
        case "routed":
            return {
                ANTHROPIC_BASE_URL: credential.gateway ?? credential.baseUrl,
                ANTHROPIC_AUTH_TOKEN: credential.authToken.trim() === "" ? NO_KEY : credential.authToken,
                ...headersEnv(credential.headers),
                ...(model !== undefined ? routedEnv(credential, model) : {}),
            };
        case "claude-oauth":
            return { CLAUDE_CODE_OAUTH_TOKEN: credential.token, ...claudeBaseEnv(credential) };
        // The container's own key, handed over by name: the daemon's environment no longer holds it (sealed-env.ts).
        case "container":
            return { ...containerKeyEnv("claude"), ...(credential.gateway !== undefined ? { ANTHROPIC_BASE_URL: credential.gateway } : {}) };
    }
};

// The CLI's own reporting and housekeeping requests, off: its telemetry, its error reports, and what it fetches for
// itself (update checks, release notes). Also what a turn on somebody's endpoint runs with (run/decide/profile-loop.ts).
export const QUIET_CLI_ENV = { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_ERROR_REPORTING: "1", DISABLE_TELEMETRY: "1" } as const;

// Behind the privacy shield the CLI's own reporting is switched off too (error reports and telemetry carry excerpts of
// what it was doing, and go to the CLI vendor's own services, past the gateway).
const shieldedEnv = (credential: HarnessCredential): Record<string, string> => (credential.gateway !== undefined ? QUIET_CLI_ENV : {});

// The CLI's tool search, said either way so both arms of the experiment are the switch and not the CLI's own rule, which
// turns it off for any base URL that is not Anthropic's host, the privacy shield's gateway included. Only for a native
// Claude credential: the gateway relays `tool_reference` blocks and the beta header as they came, a translator may not.
const toolSearchEnv = (credential: HarnessCredential, toolSearch: boolean | undefined): Record<string, string> =>
    toolSearch === undefined || (credential.kind !== "claude-oauth" && credential.kind !== "container")
        ? {}
        : { ENABLE_TOOL_SEARCH: toolSearch ? "true" : "false" };

// A spawned child writes its prompt cache at 5 minutes, as Claude Code's own subagents do. A child is a whole CLI session,
// and the CLI gives a session on a subscription 1-hour writes (CLI 2.1.332: CLAUDE_CODE_PROMPT_CACHE_TTL, "5m" or "1h",
// above every setting for the main conversation), billed at 2x base input against 1.25x for 5 minutes. A child's own
// requests come seconds apart and nothing keeps its cache warm once it ends (keepable-request.ts keepableOf), so the hour
// is paid for and never read. A wait inside its turn that outlasts the five minutes is held by the gateway, one cache read
// at a time (privacy/gateway/cache-hold.ts). Only for a first-party credential: elsewhere the CLI writes 5 minutes already.
// prompt-cache.ts ttlFromCredential infers the same lifetime for the same turns.
const SPAWNED_CACHE_TTL_ENV = { CLAUDE_CODE_PROMPT_CACHE_TTL: "5m" } as const;

const spawnedCacheEnv = (credential: HarnessCredential, spawned: boolean | undefined): Record<string, string> =>
    spawned === true && (credential.kind === "claude-oauth" || credential.kind === "container") ? SPAWNED_CACHE_TTL_ENV : {};

// Env for a Claude Code harness process. `helper` is a sealed request rather than a turn (agent-request.ts
// `policy.sealed`): a turn tolerates waiting (resumable), a helper should fail fast. `spawned` is a turn of a conversation
// another one spawned (TurnSpec.spawnDepth above 0).
export const harnessEnv = (
    credential: HarnessCredential,
    options: {
        readonly model?: string | undefined;
        readonly helper?: boolean;
        readonly toolSearch?: boolean | undefined;
        readonly spawned?: boolean | undefined;
    } = {},
): Record<string, string> => ({
    IS_SANDBOX: "1",
    // Turn-only: rides out provider blips via retries instead of dying and resuming; helpers fail fast.
    ...(options.helper === true ? {} : { CLAUDE_CODE_RETRY_WATCHDOG: "1" }),
    ...credentialEnv(credential, options.model),
    ...shieldedEnv(credential),
    // Whether connected tools' schemas wait behind the CLI's tool search (the turn's `policy.toolSearch`).
    ...toolSearchEnv(credential, options.toolSearch),
    ...spawnedCacheEnv(credential, options.spawned),
});

// The resolver's answer as the credential a harness request carries: a routed endpoint, a stored account's token, or
// nothing, which leaves the container's own env to authenticate.
export const harnessCredentialOf = (credentials: HarnessCredentials): HarnessCredential => {
    const { endpoint, oauthToken, allowance } = credentials;
    if (endpoint !== undefined) {
        return {
            kind: "routed",
            baseUrl: endpoint.baseUrl,
            authToken: endpoint.authToken,
            ...opt("headers", endpoint.headers),
            ...opt("contextWindow", endpoint.contextWindow),
            ...opt("allowance", allowance),
        };
    }
    if (oauthToken === undefined) {
        return { kind: "container" };
    }
    return { kind: "claude-oauth", token: oauthToken };
};

export type HarnessCredentialsResult =
    | { readonly ok: true; readonly credentials: HarnessCredentials }
    | {
          readonly ok: false;
          readonly code?: "subscription-required" | "claude-reauth" | "trial-unavailable";
          readonly message: string;
          // The account the refusal is about, where it names one: what a reconnect badge belongs on.
          readonly account?: string;
      };

// Validates a routed model pick against the live catalog; context-budget.ts budgets against the same model this sends.
export { routedModel } from "./routes/model-routes.js";

// What resolving a harness credential reads of the daemon: the stores behind every provider's credential, the runner's
// parent, and the endpoint catalogs a routed pick is validated against.
export type HarnessCredentialDeps = Pick<
    Services,
    | "accountUsage"
    | "burnRates"
    | "capabilities"
    | "claudeSeats"
    | "claudeStore"
    | "cliProxy"
    | "config"
    | "endpointModels"
    | "headroom"
    | "logger"
    | "minted"
    | "privacyShield"
    | "providerAccounts"
    | "providerCatalogs"
    | "providerRefusals"
    | "runnerParent"
    | "runOuts"
    | "sandboxSettings"
    | "translatorGateway"
    | "wakeLocalModel"
>;

// A route the harness can take, as the credentials it carries: the URL and bearer (Anthropic Messages, so the base with
// no version path), whose account answered, and whose allowance it spends.
const harnessOfRoute = (result: RouteResult): HarnessCredentialsResult => {
    if (!result.ok) {
        return result;
    }
    const { route } = result;
    return {
        ok: true,
        credentials: {
            endpoint: {
                baseUrl: `${route.endpoint.base}${route.endpoint.path}`,
                authToken: route.endpoint.token,
                ...opt("headers", route.endpoint.headers),
                model: route.model,
                ...opt("contextWindow", route.via === "endpoint" ? undefined : route.modelRow?.contextWindow),
            },
            ...opt("account", route.account),
            ...opt("allowance", route.allowance),
        },
    };
};

// Why a provider that only runs on its own runtime refuses the Claude Code harness, where there is more to say than that.
const OWN_RUNTIME_ONLY: Readonly<Record<string, string>> = {
    gemini: "Gemini doesn't run under the Claude Code harness, Google refuses that loop. It runs on its own runtime instead.",
};

// How long an unnamed pick waits for headroom to refresh before ranking accounts.
const PICK_REFRESH_WAIT_MS = 1_000;

export const resolveHarnessCredentials = async (
    services: HarnessCredentialDeps,
    input: { readonly agent: AgentProvider | undefined; readonly account?: string; readonly model?: string },
): Promise<HarnessCredentialsResult> => {
    // A runner resolves via its parent first, falling back to an account of its own if the parent is unreachable. One with
    // none says that, never that no account is connected: the accounts are its parent's.
    const parent = services.runnerParent.current;
    if (parent !== undefined) {
        try {
            return await parent.resolve({
                ...(input.agent !== undefined ? { agent: input.agent } : {}),
                ...(input.account !== undefined ? { account: input.account } : {}),
                ...(input.model !== undefined ? { model: input.model } : {}),
            });
        } catch (error) {
            services.logger.warn({ err: error }, "runner: the parent's credential door is unreachable — falling back to this runner's own accounts");
            const { claudeCodeOauthToken, anthropicApiKey } = services.config;
            if ((input.agent ?? "claude") === "claude" && claudeCodeOauthToken === "" && anthropicApiKey === "" && (await services.claudeStore.list()).length === 0) {
                return { ok: false, message: "This runner could not reach the sandbox it works for, which holds its Claude accounts. Send again once it is back." };
            }
        }
    }
    // An endpoint, a minted key or the translator: a route on the Claude Code loop (routes/model-routes.ts).
    const endpointId = input.agent === undefined ? undefined : endpointIdOf(input.agent);
    if (input.agent !== undefined && endpointId !== undefined) {
        return harnessOfRoute(await resolveRoute(services, { provider: input.agent, loop: "claude-code", model: input.model }));
    }
    // A provider that doesn't offer the Claude Code loop runs only on its own, so it has no credential here.
    const spec = input.agent === undefined ? undefined : providerSpec(input.agent);
    if (spec !== undefined && !loopsOf(spec.id).includes("claude-code")) {
        return {
            ok: false,
            message: OWN_RUNTIME_ONLY[spec.id] ?? `${spec.label} doesn't run under the Claude Code harness. It runs on its own runtime instead.`,
        };
    }
    if (spec !== undefined && (spec.auth.kind === "minted" || spec.auth.kind === "translator")) {
        return harnessOfRoute(await resolveRoute(services, { provider: spec.id, loop: "claude-code", account: input.account, model: input.model }));
    }
    // An unnamed account is placed by the sandbox's one placement (accounts/placement.ts unnamedPlacement: the fan-out
    // planner's pick with what already runs on each account counted, else the verdicts' order); a named account is never
    // filtered here. Routing decided it before this: a conversation's remembered account is moved off one that cannot
    // serve where the turn is planned (providers/accounts/blocked-account.ts), so a named account is a choice made for
    // this turn, or the ready account the turn was moved to. The only account there is runs whatever its state: a
    // failure now explains itself, unlike a stale verdict.
    // Refreshed within a bounded wait: a slow endpoint costs the pick freshness, not the turn its start.
    const unnamed = input.account === undefined;
    const connected = unnamed ? await services.claudeStore.list() : [];
    if (unnamed && connected.length > 1) {
        await services.headroom.refresh({ scope: { providers: ["claude"] }, withinMs: PICK_REFRESH_WAIT_MS });
    }
    const accountId = input.account ?? (await unnamedPlacement(services, "claude", connected, (await claudePickModel(services, input.model))?.id))?.id;
    // A refresh failure joins the other refusals rather than throwing past the caller.
    let oauthToken: string | undefined;
    if (accountId !== undefined) {
        try {
            oauthToken = await ensureFreshToken(services.claudeStore, accountId);
        } catch (error) {
            return { ok: false, message: error instanceof Error ? error.message : "claude credentials unavailable" };
        }
    }
    // A named account that yields no token refuses whatever else could authenticate: the container's own credential is
    // a different identity, and running on it is an account switch nobody chose. An unnamed turn may still fall to it.
    const named = input.account !== undefined;
    if (oauthToken === undefined && (named || (services.config.claudeCodeOauthToken === "" && services.config.anthropicApiKey === ""))) {
        // A connected-but-revoked account gets a reconnect refusal, not a generic no-account message.
        const revoked = accountId !== undefined && (await services.claudeStore.list()).some((a) => a.id === accountId && a.needsReauth === true);
        if (revoked) {
            return {
                ok: false,
                code: "claude-reauth",
                message: "Claude sign-in was revoked, reconnect the account to pick this conversation back up.",
                account: accountId,
            };
        }
        return { ok: false, message: named ? goneAccountMessage("Claude") : "No Claude account connected, connect it in Setup before chatting." };
    }
    // Attribution follows the token: an account whose refresh yielded nothing served none of this turn.
    if (oauthToken === undefined) {
        return { ok: true, credentials: {} };
    }
    // A rotation mid-turn never refuses it: the gateway sends the account's current token in place of this one
    // (privacy/harness-route.ts), and asks for a replacement once the API refuses it.
    return { ok: true, credentials: { oauthToken, ...(accountId !== undefined ? { account: accountId } : {}) } };
};
