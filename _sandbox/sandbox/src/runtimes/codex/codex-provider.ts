import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentProvider, AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { PROVIDER_VENDOR } from "@intentic/sandbox-contract/models/agent-catalog";
import type { Config } from "../../env.config.js";
import {
    type AgentAdapter,
    attemptProbe,
    healthReady,
    healthUnavailable,
    healthUnknown,
    privacyTurnRefusal,
    type TurnRefusal,
} from "../../agent/providers/adapter.js";
import type { AgentRequest, CodexCredential } from "../../agent/providers/agent-request.js";
import { opt } from "../../opt.js";
import { type ProviderModule, translatorAccountEntries, translatorReady } from "../../agent/providers/provider-module.js";
import { type CliProxyClient, connectedTranslatorProviders } from "../../agent/providers/translator.js";
import type { Services } from "../../composition.js";
import { engineReady } from "../../engines/engine-resolve.js";
import { doorServed, type DoorToolsDeps } from "../daemon-tools/door-tools.js";
import { createCodexAgent } from "./codex-agent.js";
import { stallGuarded } from "../decorators/stall-guard.js";
import { type CodexCatalog, createCodexCatalog } from "./codex-catalog.js";
import { writeCodexConfig } from "./codex-config.js";
import { CODEX_HELD } from "./codex-held.js";
import { codexUnready, CONNECT_CHATGPT, NO_TRANSLATOR } from "./codex-readiness.js";
import { CODEX_BINARY_MISSING, codexBinary } from "./codex-path.js";
import { resolveRoute, type RouteDeps, routeReadiness, routeSlug } from "../../agent/providers/routes/model-routes.js";
import { fleetCapacityOf } from "../../usage/serviceability/serviceability.js";
import { codexThreadExists } from "./codex-sessions.js";
import { requireRootAgentExecution } from "../../workload/agent-execution.js";

// Everything Codex contributes to the daemon, listed in runtimes/runtime-table.ts; the runtime files keep their own jobs.

export interface CodexSlice {
    // Codex's own catalog; a native turn resolves its model here instead of the SDK's rejected gpt-5-codex default.
    readonly codexModels: CodexCatalog;
    // Sandbox-wide CODEX_HOME (sessions + config.toml picking the translator provider); the adapter's default.
    readonly codexHome: string;
    // Whether a thread's rollout exists in CODEX_HOME; false opens a fresh thread on resume instead of failing.
    readonly codexThreadExists: (threadId: string) => Promise<boolean>;
    readonly codexAgent: (request: AgentRequest<CodexCredential>) => AsyncGenerator<AgentEvent>;
}

// Codex's app-server has no watchdog of its own: one gone silent with nothing open is ended by the stall guard, and the
// turn is re-run on backoff as an outage.
const guardedCodex =
    (agent: (request: AgentRequest<CodexCredential>) => AsyncGenerator<AgentEvent>) =>
    (request: AgentRequest<CodexCredential>): AsyncGenerator<AgentEvent> =>
        stallGuarded(request, agent, {
            local: request.spec.timeouts === "local",
            said: (why) => `Codex stopped responding: ${why}. It was stopped; send again to retry.`,
        });

export const createCodexSlice = (input: {
    readonly config: Config;
    readonly authRoot: string;
    // What the translator's Codex credentials are registered for, benched or not (CliProxyClient.planModels), and what the
    // provider refused on all of them that the translator still lists (CliProxyClient.refusedModels).
    readonly translator?: Pick<CliProxyClient, "planModels" | "refusedModels">;
}): CodexSlice => {
    const { translator } = input;
    // Base dir for the sandbox-wide CODEX_HOME; also the adapter's OPENAI_API_KEY-fallback default home.
    const codexHome = join(input.authRoot, "codex");
    return {
        codexModels: createCodexCatalog(
            input.config,
            codexHome,
            translator === undefined
                ? {}
                : { planModels: () => translator.planModels("codex"), refusedModels: () => translator.refusedModels("codex") },
        ),
        codexHome,
        codexThreadExists: (threadId) => codexThreadExists(codexHome, threadId),
        codexAgent: guardedCodex(createCodexAgent({ codexHome })),
    };
};

// What a Codex turn is planned from: the translator's accounts, the catalog, and the stores behind another provider's route.
export type CodexPlanDeps = DoorToolsDeps & RouteDeps & Pick<Services, "cliProxy" | "codexAgent" | "codexModels" | "config" | "privacyShield">;

// Which credential a Codex turn runs on, the model it names, and whose account the turn is stamped with: the
// subscription through the translator (behind the privacy shield's gateway where one stands), the container's
// OPENAI_API_KEY, or another provider's route; a refusal when none can serve it. `model` is absent where Codex's own
// catalog decides it (a ChatGPT turn naming none).
type CodexRoute =
    | {
          readonly ok: true;
          readonly credential: CodexCredential;
          readonly model?: string;
          readonly attribution?: string;
          // The only efforts the route takes for the model, where it refuses any other; absent, a turn's own goes as named.
          readonly onlyEfforts?: readonly string[];
      }
    | TurnRefusal;

const codexRoute = async (services: CodexPlanDeps, input: AgentTurn): Promise<CodexRoute> => {
    // The subscription via the translator is the credential; the container OPENAI_API_KEY is the only fallback.
    const subscribed = services.config.translator.url !== "" && (await services.cliProxy.accounts()).codex.length > 0;
    if (!subscribed && services.config.openaiApiKey === "") {
        return {
            ok: false,
            code: "subscription-required",
            message: services.config.translator.url === "" ? NO_TRANSLATOR : CONNECT_CHATGPT,
        };
    }
    // The privacy shield stands between Codex and the translator; the API-key fallback talks to OpenAI directly, which
    // nothing here can stand in front of, so while the shield is on it runs only if Codex is trusted.
    try {
        if (subscribed) {
            // Subscription turns go to the daemon's translator gateway, under a session signed for ChatGPT, which places
            // each request on one account (translator-gateway.ts); the translator's fixed bearer rides as well, and
            // behind the shield the gateway is the shield's upstream.
            const routed = await services.translatorGateway.baseUrlFor("codex");
            const gateway = await services.privacyShield.baseUrlFor({ provider: "codex", upstream: routed, conversationId: input.conversationId });
            return {
                ok: true,
                attribution: "codex-subscription",
                credential: { kind: "codex-endpoint", baseUrl: gateway ?? routed, authToken: services.config.translator.token },
            };
        }
        const refused = await services.privacyShield.refusal({ provider: "codex", conversationId: input.conversationId, route: "own-key" });
        if (refused !== undefined) {
            return privacyTurnRefusal(refused);
        }
    } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : "the privacy shield's policy could not be read" };
    }
    // The dev path falls to Codex's own key.
    return { ok: true, credential: { kind: "container" } };
};

// Another provider's model on Codex: its route on the Responses wire (routes/model-routes.ts) as a per-thread provider
// block of its own, behind the privacy shield's gateway where one stands, keyed by the route's own provider.
const hostedCodexRoute = async (services: CodexPlanDeps, input: AgentTurn, provider: AgentProvider): Promise<CodexRoute> => {
    const resolved = await resolveRoute(services, { provider, loop: "codex", account: input.account, model: input.model });
    if (!resolved.ok) {
        return resolved;
    }
    const { route } = resolved;
    let gateway: string | undefined;
    try {
        gateway = await services.privacyShield.baseUrlFor({ provider: route.shield, upstream: route.endpoint.base, conversationId: input.conversationId });
    } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : "the privacy shield's policy could not be read" };
    }
    return {
        ok: true,
        model: route.model,
        ...opt("attribution", route.attribution),
        ...opt("onlyEfforts", route.strictEffort === true ? (route.modelRow?.efforts ?? []) : undefined),
        credential: {
            kind: "codex-endpoint",
            baseUrl: gateway ?? route.endpoint.base,
            authToken: route.endpoint.token,
            ...opt("allowance", route.allowance),
            hosted: {
                id: `intentic-${routeSlug(provider)}`,
                path: route.endpoint.path,
                ...opt("contextWindow", route.modelRow?.contextWindow),
                ...opt("acceptsImages", route.modelRow?.acceptsImages),
                ...opt("efforts", route.via === "endpoint" ? route.modelRow?.efforts : undefined),
                ...opt("headers", route.endpoint.headers),
            },
        },
    };
};

// The ChatGPT subscription's allowance, read off the translator for the model the turn runs: the proxy benches a
// credential a 429 refused until the Retry-After it was quoted, so this is that wait, which Codex itself never tells this
// client (limit-wait.ts). A hosted route brought its own; the container's key has none to read.
const withCodexAllowance = (services: CodexPlanDeps, credential: CodexCredential, model: string): CodexCredential =>
    credential.kind !== "codex-endpoint" || credential.hosted !== undefined || credential.allowance !== undefined
        ? credential
        : { ...credential, allowance: { vendor: PROVIDER_VENDOR.codex, capacity: () => fleetCapacityOf(services, "codex", { id: model }) } };

// Native Codex turns ride app-server behind the translator, with the turn's MCP servers as http servers in its per-thread
// config, the `gate` its per-thread PreToolUse, PostToolUse and Stop hooks call among them (codex-hooks.ts). Plan emulation
// restarts app-server between review and execution; a fresh process rereads the same manifest. Mid-turn steering rides a
// real queue (`turn/steer`), like Pi's. A sealed request (a helper's one prompt, or a picture asked of the sandbox's
// `images` tool) runs with every tool of the loop's own off but the picture one where it asked for a picture
// (turn/codex-sealed.ts `sealedConfig`).
const planCodexTurn = doorServed<CodexPlanDeps, CodexCredential, AgentTurn>(async (services, input, context) => {
    // ChatGPT is Codex's own provider; any other rides its route on the Responses wire.
    const provider = input.agent ?? "codex";
    const route = provider === "codex" ? await codexRoute(services, input) : await hostedCodexRoute(services, input, provider);
    if (!route.ok) {
        return route;
    }
    // A hosted route named its model already; for ChatGPT an empty model resolves the catalog default (discovery, never
    // empty), and an explicit one rides through as-is.
    const model = route.model ?? (input.model !== undefined && input.model !== "" ? input.model : (await services.codexModels.models()).default);
    // One left from another model (a chat's, an automation's pin) is dropped here: Codex sends what it is told.
    const { effort, ...spec } = context.base.spec;
    const taken = effort === undefined || route.onlyEfforts === undefined || route.onlyEfforts.includes(effort) ? effort : undefined;
    return {
        ok: true,
        loop: services.codexAgent,
        request: { ...context.base, spec: { ...spec, ...opt("effort", taken), model }, credential: withCodexAllowance(services, route.credential, model) },
        // Attribution key: the shared subscription serving every ChatGPT turn, a hosted route's account where it picked one,
        // else undefined (the api-key fallback, the translator's pool for another provider).
        account: route.attribution,
        mounts: { gate: true, onDemand: true },
    };
});

// What the Codex adapter reads: its arm's deps, the readiness answer's, and the thread store a resume asks.
export type CodexAdapterDeps = CodexPlanDeps & Pick<Services, "authRoot" | "codexThreadExists">;

const CODEX_ADAPTER: AgentAdapter<"codex", CodexAdapterDeps> = {
    runtime: "codex",
    held: CODEX_HELD,
    preflight: planCodexTurn,
    // Same question planCodexTurn answers, without building a turn (codex-readiness.ts).
    health: async (services) => {
        const probed = await attemptProbe(async () => ({ unready: await codexUnready(services) }));
        if (probed === undefined) {
            return healthUnknown();
        }
        return probed.unready === undefined ? healthReady() : healthUnavailable(probed.unready);
    },
    // Another provider on Codex needs the CLI and its own route, not a ChatGPT sign-in.
    hostHealth: async (services, provider) => {
        if (provider === "codex") {
            return CODEX_ADAPTER.health(services);
        }
        if ((await codexBinary()) === undefined) {
            return healthUnavailable(CODEX_BINARY_MISSING);
        }
        const readiness = await attemptProbe(() => routeReadiness(services, provider, "codex"));
        if (readiness === undefined) {
            return healthUnknown();
        }
        return readiness.ready ? healthReady() : healthUnavailable(readiness.detail);
    },
    // The shared CODEX_HOME is not a domain's store; retain its root lookup, not an unplaced domain probe.
    holdsSession: async (services, sessionId, execution) => {
        requireRootAgentExecution(execution, "Codex's shared session probe");
        return services.codexThreadExists(sessionId);
    },
    // Serves helpers too, and the pictures the `images` tool asks for: the Codex loop reads `policy.sealed`.
    sealed: true,
};

// Reads connection state from disk, never a live probe: on a core image the translator binary is absent, so a probe
// would always say disconnected and block the rebuild that installs it.
export const codexConnected = async (services: Pick<Services, "authRoot" | "config">): Promise<boolean> =>
    services.config.openaiApiKey !== "" || (await connectedTranslatorProviders(services.authRoot)).has("codex");

// What the Codex module reads beyond its adapter: the CODEX_HOME its boot writes the config into.
export type CodexProviderDeps = CodexAdapterDeps & Pick<Services, "codexHome">;

export const codexProvider: ProviderModule<CodexProviderDeps> = {
    id: "codex",
    adapters: [CODEX_ADAPTER],
    catalog: (services) => services.codexModels.models(),
    // Ready means the translator holds a ChatGPT subscription, not the OPENAI_API_KEY fallback: this feeds routed-turn
    // pickers, which the container key can't serve.
    ready: translatorReady("codex"),
    // Overwrites CODEX_HOME's config.toml at boot, naming the translator only when a copy is here: every image sets TRANSLATOR_URL.
    boot: (services, role, logger) => {
        void (async () => {
            if (!role.roots) {
                return;
            }
            const translatorUrl = (await engineReady("translator")) ? services.config.translator.url : "";
            await writeCodexConfig(services.codexHome, translatorUrl);
        })().catch((error: unknown) => logger.warn({ err: error }, "codex config not written"));
    },
    packs: async (services) => ((await codexConnected(services)) ? ["codex"] : []),
    secretEntries: translatorAccountEntries("codex", "ChatGPT"),
};
