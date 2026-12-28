import { endpointIdOf } from "@intentic/sandbox-contract/models/agent-catalog";
import {
    HARNESS_PROFILE_SETTINGS,
    type HarnessProfile,
    type HarnessProfileFacts,
    type HarnessProfileSettings,
    isLocalModelServer,
    parseEndpointHarness,
} from "@intentic/sandbox-contract/models/harness/harness-profile";
import { providerHas } from "@intentic/sandbox-contract/models/providers/provider-traits";
import { traitsOf } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { Services } from "../../../composition.js";
import { endpointConfigOf } from "../../../endpoints/local-model.js";
import { opt } from "../../../opt.js";
import type { SkillIndexCut } from "../../../store/loaded-skills.js";
import { charsOfTokens } from "@intentic/base/format";
import type { TurnRole } from "../../../roles/roles.js";

// The daemon's half of a turn's harness profile (contract models/harness/harness-profile.ts, which holds the table and the
// rule): the facts the rule is asked with, read off the manifest and the served model's row, and the role a turn runs
// with once its profile has had its say. Pure; the premise resolves the profile from these (turn-premise.ts).

/** A profile's row of the table; an absent profile is a request built before one was resolved, which is the full one. */
export const profileSettings = (profile: HarnessProfile | undefined): HarnessProfileSettings => HARNESS_PROFILE_SETTINGS[profile ?? "strong"];

/**
 * The built-ins a core-tools turn works with (`tools: "core"`, the lean profile): the shell and the files, in the Claude
 * Code loop's names, which every loop's tool list is read in (OpenCode maps them onto its own actions).
 */
export const CORE_BUILTINS = ["Bash", "Read", "Edit", "Write", "Glob", "Grep"] as const;

// What the owner set for the model on the card that serves it: an endpoint's own and its per-model list, or the local
// model card's one answer.
const cardOverrides = (capability: Capability, model: string | undefined): NonNullable<HarnessProfileFacts["overrides"]> => {
    if (capability.kind === "localmodel") {
        return { endpoint: capability.config.profile };
    }
    if (capability.kind !== "endpoint") {
        return {};
    }
    // The card's `harness` text; one this daemon cannot read overrides nothing.
    const harness = parseEndpointHarness(capability.config.harness);
    return { model: model === undefined ? undefined : harness?.models?.[model], endpoint: harness?.profile };
};

/**
 * What a turn's profile is resolved from, but for the role card's override, which the premise adds once the role is
 * known. `row` is the served model's catalog row (context-budget.ts servedEndpointModel), absent for a model the
 * catalog does not list; the endpoint's address still decides without it.
 */
export const harnessFactsOf = (
    provider: AgentProvider,
    model: string | undefined,
    installed: readonly Capability[],
    row: Pick<Model, "id" | "contextWindow" | "toolCalls"> | undefined,
): HarnessProfileFacts => {
    const id = endpointIdOf(provider);
    if (id === undefined) {
        return { openWeight: providerHas(provider, "openWeight") };
    }
    const capability = installed.find((held) => held.id === id);
    const config = capability === undefined ? undefined : endpointConfigOf(capability);
    if (capability === undefined || config === undefined) {
        return {};
    }
    return {
        endpoint: { baseUrl: config.baseUrl, managed: capability.kind === "localmodel" },
        window: row?.contextWindow,
        toolCalls: row?.toolCalls,
        overrides: cardOverrides(capability, row?.id ?? model),
    };
};

/** Whether a provider's models run on the owner's own hardware or network, so a turn on one needs no internet to be answered. */
export const onLocalServer = async ({ capabilities }: Pick<Services, "capabilities">, provider: AgentProvider): Promise<boolean> => {
    // Only a connection can be one, so every other provider is answered without reading the manifest.
    if (endpointIdOf(provider) === undefined) {
        return false;
    }
    const { endpoint } = harnessFactsOf(provider, undefined, await capabilities.list(), undefined);
    return endpoint !== undefined && (endpoint.managed === true || isLocalModelServer(endpoint.baseUrl));
};

/**
 * How much of the skill index a turn on a loop without a skill loader is sent (store/loaded-skills.ts): the profile's
 * cut of the descriptions, within its share of the window where the model declared one.
 */
export const skillIndexCut = (profile: HarnessProfile | undefined, window: number | undefined): SkillIndexCut => {
    const { descriptions, descriptionChars, windowShare } = profileSettings(profile).skillIndex;
    return {
        descriptions,
        ...opt("descriptionChars", descriptionChars),
        ...opt("budgetChars", window === undefined || windowShare === undefined ? undefined : charsOfTokens(Math.floor(window * windowShare))),
    };
};

// A card that puts something into the turn's own context: a tool server (an MCP card), a browser
// profile, a paired computer, browser or phone, or a plugin with skills and servers of its own. A CLI credential, an ssh
// machine or a tunnel costs the prompt nothing and is reached from the shell.
const mountsIntoTurn = (kind: string): boolean => {
    const traits = traitsOf(kind);
    return kind === "plugin" || (traits !== undefined && (traits.mintsServer || traits.sandboxBrowser || traits.peer !== undefined));
};

/**
 * The role a turn runs with under its profile. Where the profile gives it everything, the role as worn. Where it gives
 * it the core tools alone and no orchestration (lean), the shelves that bring tools into the context are shut
 * (delegating, the web tools, the credential-free browser and the desktop with it, the JS backend, extensions' tools)
 * and a card that mounts into the turn is kept only when the worn role card names it, which is what "the role
 * explicitly grants it" means: a built-in role names nothing. The shell, the files and every CLI credential stay.
 *
 * A budget, not a boundary: the worn role is what a runtime must be able to hold a turn to (role-limits.ts), so a
 * profile never turns a turn away for limits its runtime cannot keep.
 */
export const profileRole = (role: TurnRole, profile: HarnessProfile): TurnRole => {
    const settings = profileSettings(profile);
    const core = settings.tools === "core";
    const byRole = settings.reach === "role";
    if (settings.orchestration && !core && !byRole) {
        return role;
    }
    const named: ReadonlySet<string> = new Set(role.role?.capabilities ?? []);
    const { powers } = role;
    return {
        ...role,
        powers: {
            ...powers,
            delegate: powers.delegate && settings.orchestration,
            web: powers.web && !core,
            browser: powers.browser && !core,
            code: powers.code && !core,
            ...opt("extensions", core ? [] : powers.extensions),
        },
        allows: (capability) => role.allows(capability) && (!byRole || !mountsIntoTurn(capability.kind) || named.has(capability.id)),
    };
};
