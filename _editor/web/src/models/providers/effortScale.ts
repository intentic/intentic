import { providerTraits, type ProviderTraits } from "@intentic/sandbox-contract/models/providers/provider-traits";
import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { capabilitiesOf, type CatalogOption, EFFORT_TIERS, sendableThinking } from "@intentic/sandbox-contract/models/agent-catalog";
import { profileEfforts, type ResolvedReasoning, runtimeEfforts } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import { NATIVE_PROVIDERS, type NativeProvider } from "@intentic/sandbox-contract/models/provider-specs";
import { keyedBeside, providerModels } from "./providerCatalog";
import { t } from "@intentic/ui/i18n";

// Which reasoning tiers a model offers, and what a pick runs at: a scale is a property of the model, not the provider
// (Kimi K2.7 stops at 'high', K3 at 'max'), and of nothing else a reader picks: no switch takes a rung off it. Read at
// every use (composer segments, ComposerSelection.effort) rather than written back, so a smaller model never ratchets
// the pick down.

// Each tier's name in the reader's language, read at every use (a table of strings built at import would keep the
// language it was born in). A tier this build has never heard of keeps its own id.
const EFFORT_LABELS: Record<string, () => string> = {
    minimal: () => t(`chat.effortScale.minimal`),
    low: () => t(`chat.effortScale.low`),
    medium: () => t(`chat.effortScale.medium`),
    high: () => t(`chat.effortScale.high`),
    xhigh: () => t(`chat.effortScale.xhigh`),
    max: () => t(`chat.effortScale.max`),
    ultra: () => t(`chat.effortScale.ultra`),
};

// Default floor tiers, deliberately without 'max' (a provider must claim it); Claude's is the exception. A provider whose
// models take only the levels their rows publish (Gemini, Kimi) has none: the 4-rung floor drew a meter on Google rows
// whose level reached no request, and showed Low/Medium/High/X-High on Kimi before its catalog answered.
const STATIC_EFFORTS: readonly string[] = [`low`, `medium`, `high`, `xhigh`];
const CLAUDE_EFFORTS: readonly string[] = [...STATIC_EFFORTS, `max`];
const FLOORS: Record<ProviderTraits[`effortScale`], readonly string[]> = { anthropic: CLAUDE_EFFORTS, standard: STATIC_EFFORTS, published: [] };
const floorFor = (provider: AgentProvider): readonly string[] => FLOORS[providerTraits(provider)?.effortScale ?? `standard`];

// The sign-in whose ladder a provider's models climb: a native provider's own, and for a vendor's API key the sign-in it
// is sold beside, since the key reaches the same models (an Anthropic key runs Claude's, so it climbs Claude's ladder,
// Max included). Undefined for anything else: an ACP agent owns its reasoning settings, and a
// gateway's or a local server's models say nothing about what they take.
const ladderOwner = (provider: AgentProvider): NativeProvider | undefined =>
    NATIVE_PROVIDERS.find((native) => native === provider) ?? keyedBeside(provider);

// An installed ACP agent owns its reasoning settings: drawn no scale, so no pick names an effort for it, and only one a
// turn names itself (a spawn's) reaches its `thought_level` option. Otherwise a pick made on another model, never shown
// here, would set it.
export const ownsReasoning = (provider: AgentProvider, harness: AgentHarness): boolean => capabilitiesOf(provider, harness).runtime === `acp`;

// The tiers a catalog publishes for one model, when it publishes any.
const publishedEfforts = (provider: AgentProvider, modelId: string | undefined): readonly string[] | undefined => {
    const efforts = (providerModels.value[provider] ?? []).find((option) => option.value === modelId)?.efforts;
    return efforts !== undefined && efforts.length > 0 ? efforts : undefined;
};

// What an endpoint's Reasoning field declares for one of its models, as the daemon stamped it on the catalog row;
// undefined for any other provider and for a model the field does not profile.
export const reasoningOf = (provider: AgentProvider, modelId: string | undefined): ResolvedReasoning | undefined =>
    (providerModels.value[provider] ?? []).find((option) => option.value === modelId)?.reasoning;

// Every tier the model takes: an endpoint's declared tiers where its Reasoning field names any (none under
// `omit`), else live catalog tiers when reported (a model's own row first, on any endpoint), else the floor. A key's model reads its own endpoint's catalog first,
// then the same model's row on the sign-in it sits beside, then that sign-in's floor. An inherit profile with no list
// leaves all of that as it was, a vendor key's inherited ladder included.
const ladderOf = (provider: AgentProvider, modelId: string | undefined, runtime: ReturnType<typeof capabilitiesOf>["runtime"]): readonly string[] => {
    const declared = profileEfforts(reasoningOf(provider, modelId), runtime);
    if (declared !== undefined) {
        // Weakest first whatever order the field lists them in, so the meter climbs the way every other ladder does.
        return declared.toSorted((left, right) => EFFORT_TIERS.indexOf(left) - EFFORT_TIERS.indexOf(right));
    }
    // A row's own published tiers count on any endpoint, one no vendor owns included (it has no sign-in to fall back to).
    const owner = ladderOwner(provider);
    const own = publishedEfforts(provider, modelId);
    return own ?? (owner === undefined ? [] : (publishedEfforts(owner, modelId) ?? floorFor(owner)));
};

// Reasoning levels for a provider+model on the loop that runs it, weakest first; empty for an ACP agent and for an
// endpoint no vendor owns and no Reasoning field profiles. A tier the loop cannot put on the wire is never offered: the
// Claude Code loop has no spelling for `minimal` or `ultra`.
export const effortsFor = (
    provider: AgentProvider,
    modelId: string | undefined,
    harness: AgentHarness = `native`,
): CatalogOption[] => {
    const runtime = capabilitiesOf(provider, harness).runtime;
    const sendable = runtimeEfforts(runtime);
    return ladderOf(provider, modelId, runtime)
        .filter((value) => sendable === undefined || sendable.includes(value))
        .map((value) => ({ label: EFFORT_LABELS[value]?.() ?? value, value }));
};

// Whether the model thinks whatever a turn asks, as its own row says or its row on the sign-in a key sits beside: no
// switch is drawn for one, and a stored "off" is not what it does.
export const alwaysThinks = (provider: AgentProvider, modelId: string | undefined): boolean =>
    [provider, ladderOwner(provider)].some(
        (id) => id !== undefined && (providerModels.value[id] ?? []).find((option) => option.value === modelId)?.alwaysThinks === true,
    );

// Whether a turn on this selection thinks, as its switch stands and as the model and the tier have it: undefined where
// nothing has said.
export const thinkingInForce = (
    provider: AgentProvider,
    modelId: string | undefined,
    effort: string | undefined,
    thinking: boolean | undefined,
): boolean | undefined => (alwaysThinks(provider, modelId) ? true : sendableThinking(effort, thinking));

// The tier a selection actually runs at: the pick itself if offered, else the strongest weaker tier the model has (or
// its weakest). An off-scale effort lights no segment and sends a tier the runtime never accepted.
export const clampEffort = (
    effort: string,
    provider: AgentProvider,
    modelId: string | undefined,
    harness: AgentHarness = `native`,
): string => {
    const offered = effortsFor(provider, modelId, harness).map((option) => option.value);
    if (offered.length === 0 || offered.includes(effort)) {
        return effort;
    }
    const wanted = EFFORT_TIERS.indexOf(effort);
    const ranked = offered.toSorted((left, right) => EFFORT_TIERS.indexOf(left) - EFFORT_TIERS.indexOf(right));
    return ranked.findLast((value) => EFFORT_TIERS.indexOf(value) <= wanted) ?? ranked[0]!;
};

// How a lit rung is filled, one shade per step, the weakest at half the brand and the strongest near all of it: the
// composer's meter and every picture of a tier (a child's run, EffortRungs) light the same ladder the same way.
export const effortRungFill = (index: number, rungs: number): string =>
    `color-mix(in oklab, var(--color-primary-500) ${50 + (index / Math.max(1, rungs - 1)) * 45}%, transparent)`;

// Label for the tier a selection runs at: clamp first, then name the rung. Undefined for a pick with no tier pinned.
// Shared since the settings row, every run button, and the extension API all name the same fact.
export const effortLabelOf = (
    effort: string | undefined,
    provider: AgentProvider,
    modelId: string | undefined,
    harness: AgentHarness = `native`,
): string | undefined => {
    if (effort === undefined || effort === ``) {
        return undefined;
    }
    const running = clampEffort(effort, provider, modelId, harness);
    return effortsFor(provider, modelId, harness).find((option) => option.value === running)?.label ?? running;
};

// Where a selection's tier sits on its model's ladder, by the same clamp as its label: the rung the composer's meter
// lights, from 0, and how many it draws. Undefined for a pick with no tier, and for a provider with no ladder.
export const effortRungOf = (
    effort: string | undefined,
    provider: AgentProvider,
    modelId: string | undefined,
    harness: AgentHarness = `native`,
): { readonly rung: number; readonly rungs: number } | undefined => {
    if (effort === undefined || effort === ``) {
        return undefined;
    }
    const ladder = effortsFor(provider, modelId, harness);
    const rung = ladder.findIndex((option) => option.value === clampEffort(effort, provider, modelId, harness));
    return rung === -1 ? undefined : { rung, rungs: ladder.length };
};
