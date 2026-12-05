import type { AcpAgentConfig, Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { isTrialProvider } from "@intentic/sandbox-contract/models/agent-catalog";
import type { RoutedAgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { TurnArmPlan, TurnContext } from "../../agent/providers/adapter.js";
import { routedModel } from "../../agent/providers/harness-credentials.js";
import { profileSettings, skillIndexCut } from "../../agent/run/decide/harness-profile.js";
import { catalogFor, turnSkillCatalog } from "../../agent/run/decide/turn-skills.js";
import type { Services } from "../../composition.js";
import { endpointConfigOf } from "../../endpoints/local-model.js";
import { opt } from "../../opt.js";
import { skillCatalogNoteOf } from "../../store/loaded-skills.js";
import type { PiEndpointLaunch } from "./pi-agent.js";
import { PI_ENDPOINT_PROVIDER, piEndpointFiles, piServerOf } from "./pi-endpoint.js";
import { PI_ASK_TOOL } from "./pi-extension.js";
import { piCommandOf } from "./pi-probe.js";

// An `endpoint/<id>` turn on Pi (pi-adapter.ts): the endpoint read off its card, the model off the server's own catalog,
// the program that serves it asked once (pi-endpoint.ts piServerOf), and Pi's config for the turn rendered from all
// three. Pi here is the image's own binary, or the Pi Agent card's command where one is installed; no sign-in of its
// own is involved, since Pi talks to the endpoint with the endpoint's key.

export type PiEndpointDeps = Pick<Services, "capabilities" | "config" | "endpointModels" | "piVersion" | "wakeLocalModel">;

export type PiEndpointPlan = { readonly ok: true; readonly config: AcpAgentConfig; readonly endpoint: PiEndpointLaunch } | Extract<TurnArmPlan, { ok: false }>;

/** Said where the image carries no Pi, or one older than the daemon's extension needs. */
export const PI_MISSING =
    "This sandbox has no Pi new enough to run a model endpoint (0.99 or later). Run a sandbox built from the published image, or pick Claude Code for this endpoint.";

// The tools a core-tools profile (lean) gives Pi: its four built-ins (Pi's own default set), the question the daemon's
// extension registers, and every tool of the turn's MCP servers, which the daemon already cut to the profile's mounts
// (profileRole). Pi keeps MCP tools out of a `--tools` list that names none of them, so the pattern names them all.
export const PI_CORE_TOOLS = ["read", "bash", "edit", "write", PI_ASK_TOOL, "mcp__*"] as const;

const refuse = (message: string): Extract<TurnArmPlan, { ok: false }> => ({ ok: false, message });

// Pi holds 4,096 tokens of the window back from every reply as a margin for a miscounted prompt (pi-ai's
// clampMaxTokensToContext), so on a 4,096-token window it asks for one token and gets one: the one real turn against
// Ollama's default window did exactly that (2026-12-05). Below this a turn is refused here, naming the fix. Lean's own
// floor (32k, context-budget.ts) already turns such a model away; this catches a profile set by hand on a small window.
const PI_MINIMUM_WINDOW = 16_384;

const cramped = (id: string, window: number): string =>
    `${id} serves this model with a ${String(window)}-token window, and Pi keeps 4,096 tokens of it free, which leaves no room for a reply. ` +
    "Raise the context size the server runs the model with (OLLAMA_CONTEXT_LENGTH for Ollama, the model's context length in LM Studio), or pick Claude Code for this endpoint.";

// Where a profile lists skills shorter than their descriptions (lean names them alone), Pi loads no skill folders, since
// its own listing always carries every description: the turn is told the index instead, cut as the profile cuts it,
// with each skill's path for its read tool.
const skillNoteOf = async (
    services: Pick<Services, "config">,
    context: Pick<TurnContext, "localCwd" | "effectiveCwd" | "base" | "role" | "harnessProfile">,
    window: number | undefined,
): Promise<string | undefined> => {
    const role = context.role?.role?.id;
    const catalog = await turnSkillCatalog(
        { workspace: false, builtIn: false, kit: false },
        { localCwd: context.localCwd, effectiveCwd: context.effectiveCwd, builtIn: services.config.builtInSkillsDir },
        role === undefined ? [] : [{ id: role }],
    );
    const denied = new Set((context.base.policy.disallowedTools ?? []).flatMap((rule) => /^Skill\((.+)\)$/u.exec(rule)?.slice(1, 2) ?? []));
    return skillCatalogNoteOf(catalogFor(catalog, role), denied, skillIndexCut(context.harnessProfile, window));
};

/** Whether a profile's skill index is Pi's own (every description), so the turn loads the skill folders themselves. */
export const piLoadsSkills = (context: Pick<TurnContext, "harnessProfile">): boolean => profileSettings(context.harnessProfile).skillIndex.descriptions === "full";

/**
 * Everything an endpoint turn's Pi needs, or the refusal that names the fix: the trial is Claude Code's alone, the card
 * must still be there, its server must list the model, and the image's Pi must take the daemon's extension.
 */
export const planPiEndpoint = async (
    services: PiEndpointDeps,
    id: string,
    input: Pick<RoutedAgentTurn, "agent" | "model">,
    context: Pick<TurnContext, "localCwd" | "effectiveCwd" | "base" | "role" | "harnessProfile">,
    granted: readonly Capability[],
): Promise<PiEndpointPlan> => {
    if (isTrialProvider(input.agent)) {
        return refuse("The free trial runs under Claude Code only. Pick Claude Code for it, or connect your own model.");
    }
    const capability = await services.capabilities.get(id);
    const config = capability === undefined ? undefined : endpointConfigOf(capability);
    if (capability === undefined || config === undefined) {
        return refuse(`Unknown model endpoint "${id}", add it as an Endpoint capability first.`);
    }
    const command = piCommandOf(granted);
    if ((await services.piVersion(granted)) === undefined) {
        return refuse(PI_MISSING);
    }
    const managed = capability.kind === "localmodel";
    if (managed) {
        await services.wakeLocalModel(id);
    }
    const catalog = await services.endpointModels.models(id, config);
    const model = routedModel(catalog, input.model);
    const row = catalog.models.find((entry) => entry.id === model);
    if (row === undefined) {
        return refuse(`${id} has published no models, check the server is running at ${config.baseUrl} and has a model loaded.`);
    }
    if (row.contextWindow !== undefined && row.contextWindow < PI_MINIMUM_WINDOW) {
        return refuse(cramped(id, row.contextWindow));
    }
    const server = await piServerOf(config, row, managed);
    const profile = context.harnessProfile;
    const core = profileSettings(profile).tools === "core";
    const skillNote = piLoadsSkills(context) ? undefined : await skillNoteOf(services, context, row.contextWindow);
    return {
        ok: true,
        config: { command },
        endpoint: {
            agentDir: piEndpointFiles({ config, row, server, ...opt("profile", profile), ...opt("timeouts", context.base.spec.timeouts) }),
            model: { provider: PI_ENDPOINT_PROVIDER, id: row.id },
            ...opt("tools", core ? PI_CORE_TOOLS : undefined),
            ...opt("skillNote", skillNote),
        },
    };
};
