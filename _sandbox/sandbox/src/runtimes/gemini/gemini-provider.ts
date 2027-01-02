import { join } from "node:path";
import { OPENCODE_HELD } from "../opencode/held/opencode-held.js";
import { withOpenCodeToolNames } from "../opencode/opencode-mcp.js";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import { PROVIDER_ACCESS } from "@intentic/sandbox-contract/models/agent-catalog";
import { attemptProbe, type AgentAdapter, healthReady, healthUnavailable, healthUnknown, privacyTurnRefusal } from "../../agent/providers/adapter.js";
import type { AgentRequest, ContainerCredential } from "../../agent/providers/agent-request.js";
import { doorServed, type DoorToolsDeps } from "../daemon-tools/door-tools.js";
import {
    engineMissing,
    enginesReady,
    type ProviderModule,
    translatorAccountEntries,
    translatorReady,
} from "../../agent/providers/provider-module.js";
import type { Services } from "../../composition.js";
import type { Config } from "../../env.config.js";
import type { CliProxyClient } from "../../agent/providers/translator.js";
import { createGeminiCatalog, type GeminiCatalog } from "./gemini-catalog.js";
import { sharedServerRefusal } from "../../privacy/harness-route.js";
import { requireRootAgentExecution } from "../../workload/agent-execution.js";

// Everything Gemini contributes, listed in runtimes/runtime-table.ts: the OpenCode loop Grok runs on, on its own backend.

export interface GeminiSlice {
    // Never empty (discovery → persisted → seed); OpenCode's server config also reads it to register ids at boot.
    readonly geminiModels: GeminiCatalog;
    // Same OpenCode loop grokAgent runs on, just a different backend; built from the same factory, not a separate
    // adapter.
    readonly geminiAgent: (request: AgentRequest<ContainerCredential>) => AsyncGenerator<AgentEvent>;
}

// The loop comes built: one warm OpenCode server serves Grok and Gemini both, only the backend the prompt names differs.
export const createGeminiSlice = (input: {
    readonly config: Config;
    readonly authRoot: string;
    readonly geminiAgent: GeminiSlice["geminiAgent"];
    // Where each model's thinking scale is read, the translator's management catalog, and which models Google retired;
    // absent offers no effort and every model listed.
    readonly cliProxy?: Pick<CliProxyClient, "models" | "retiredModels">;
    // The catalog as this daemon's turns read it: its own translator's, or on a runner its parent's (runners/sign-ins/lent-stores.ts).
    readonly lent?: (own: GeminiCatalog) => GeminiCatalog;
}): GeminiSlice => {
    const own = createGeminiCatalog(input.config, join(input.authRoot, "gemini", "models.json"), fetch, input.cliProxy);
    return { geminiModels: input.lent?.(own) ?? own, geminiAgent: input.geminiAgent };
};

// Gemini on the same OpenCode loop Grok runs on, pointed at the translator instead of xAI; OpenCode holds no
// credential, CLIProxyAPI does, the same as a routed turn. Exists because the Claude Code loop's baked-in identity line
// gets every Google account refused as a false quota error.
// What a Gemini turn is planned from (the translator's accounts, the Google catalog it serves), and the OpenCode sessions
// a resume asks.
export type GeminiAdapterDeps = DoorToolsDeps & Pick<Services, "cliProxy" | "config" | "geminiAgent" | "geminiModels" | "openCode" | "privacyShield">;

export const planGeminiTurn = doorServed<GeminiAdapterDeps, ContainerCredential, AgentTurn>(async (services, input, context) => {
    // Coded like Codex's and Cursor's sign-in gates: uncoded, a refusal at the door reads as an unclassified turn death
    // (`carry` on the stop ladder, `whose: "ours"`) and pages the problem feed after one person's single failure.
    if (services.config.translator.url === "") {
        return {
            ok: false,
            code: "subscription-required",
            message: "This sandbox has no model translator, so Gemini can't run here. Run a sandbox built from the published image.",
        };
    }
    if ((await services.cliProxy.accounts()).gemini.length === 0) {
        // Reads the wording off the provider's spec row, matching what the connect prompt and picker already say.
        return {
            ok: false,
            code: "subscription-required",
            message: `Connect your ${PROVIDER_ACCESS.gemini.requirement} in Sandbox ▸ Agent to run Gemini here.`,
        };
    }
    // A translator with no usable Google sign-in lists no Google model and answers every one "unknown provider".
    // `provider-outage`, not `model-unavailable`: the pin is fine, and a model-unavailable would file a plan refusal
    // against it. Outage retries briefly by itself (what the sentence asks for) and reports `whose: "provider"`.
    if ((await services.geminiModels.live()) === undefined) {
        return {
            ok: false,
            code: "provider-outage",
            message:
                "Google is connected, but the model translator isn't serving any Google model to this sandbox, so nothing can run on it. Send again in a minute; if it keeps happening, reconnect Google in Sandbox ▸ Agent.",
        };
    }
    const refused = await sharedServerRefusal(services.privacyShield, services.openCode.shielded, "gemini", input.conversationId);
    if (refused !== undefined) {
        return privacyTurnRefusal(refused);
    }
    const catalog = await services.geminiModels.models();
    // Absent and empty both mean the catalog default: the wire allows `model: ""`, and nothing was pinned.
    const pinned = input.model === undefined || input.model === "" ? undefined : input.model;
    // A pin this channel has stopped offering ends the turn rather than running on the catalog default. Substituting
    // spends a model the user did not choose, on its own separate allowance, and says so nowhere; the code holds the
    // message, reloads the picker, and leaves the choice where it belongs. The catalog keeps a de-listed row for its
    // own grace window (model-catalog.ts), so reaching this means the channel has stopped serving it, not blinked.
    if (pinned !== undefined && !catalog.models.some((entry) => entry.id === pinned)) {
        return {
            ok: false,
            code: "model-unavailable",
            message: `Google is no longer offering ${pinned}, and this chat is pinned to it. Pick another model for this chat, or send again if it comes back.`,
        };
    }
    // Never empty, so this always resolves.
    const model = pinned ?? catalog.default;
    return {
        ok: true,
        loop: services.geminiAgent,
        request: {
            ...context.base,
            spec: { ...context.base.spec, model },
            tools: withOpenCodeToolNames(context.base.tools, input.conversationId),
            credential: { kind: "container" },
        },
        mounts: { onDemand: true },
    };
});

// Own adapter row, not a second provider on Grok's, since health is keyed by runtime: sharing one entry would grey
// Gemini out over a missing xAI sign-in, or Grok out over a missing Google account. OpenCode holds no Gemini credential
// (CLIProxyAPI does); the binary is Grok's, so if `opencode` is missing, neither runs.
const OPENCODE_GEMINI_ADAPTER: AgentAdapter<"opencode-gemini", GeminiAdapterDeps> = {
    runtime: "opencode-gemini",
    held: OPENCODE_HELD,
    // Serves helpers too: the OpenCode loop reads `policy.sealed`.
    sealed: true,
    preflight: planGeminiTurn,
    health: async (services) => {
        if (services.config.translator.url === "") {
            return healthUnavailable("This sandbox has no model translator: run one built from the published image to use Gemini.");
        }
        const accounts = await attemptProbe(() => services.cliProxy.accounts());
        if (accounts === undefined) {
            return healthUnknown();
        }
        if (accounts.gemini.length === 0) {
            return healthUnavailable(`Connect your ${PROVIDER_ACCESS.gemini.requirement} in Sandbox ▸ Agent.`);
        }
        return (await enginesReady(geminiProvider)) ? healthReady() : healthUnavailable(engineMissing("the OpenCode CLI", "Google"));
    },
    holdsSession: async (services, sessionId, execution) => {
        requireRootAgentExecution(execution, "Gemini's shared OpenCode session probe");
        return services.openCode.sessionExists(sessionId);
    },
};

export const geminiProvider: ProviderModule<GeminiAdapterDeps> = {
    id: "gemini",
    engines: ["opencode"],
    adapters: [OPENCODE_GEMINI_ADAPTER],
    catalog: (services) => services.geminiModels.models(),
    ready: translatorReady("gemini"),
    // No boot or pack of its own: Grok's loop, translatorWanted's credential, catalog needs nothing started.
    secretEntries: translatorAccountEntries("gemini", "Gemini"),
};
