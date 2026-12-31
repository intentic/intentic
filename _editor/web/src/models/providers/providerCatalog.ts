import { sandboxRef, sandboxShallowRef, sandboxValue } from "@intentic/extension-api";
import { t } from "@intentic/ui/i18n";
import type { AgentCommand } from "@intentic/sandbox-contract/events/requests";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import {
    type CatalogOption,
    endpointIdOf,
    isEndpointProvider,
    isTrialProvider,
    modelsFor,
    PROVIDER_VENDOR,
    providerLabel,
} from "@intentic/sandbox-contract/models/agent-catalog";
import { isKeyOnlyProvider, KEY_PROVIDERS, keyBeside, keyNamedByDefault, type KeyOnlyProvider } from "@intentic/sandbox-contract/models/key-providers";
import { makes } from "@intentic/sandbox-contract/models/endpoints/model-kinds";
import { compareModelIds, familyOf } from "@intentic/sandbox-contract/models/model-order";
import type { HelperOnly, ModelBadge } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { ResolvedReasoning } from "@intentic/sandbox-contract/schemas/endpoint-reasoning";
import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";
import { NATIVE_PROVIDERS, type NativeProvider, PROVIDER_SPECS } from "@intentic/sandbox-contract/models/provider-specs";

// Live per-sandbox catalogs (models, defaults, commands, installed ACP agents) and the label rules
// pickers read them through. Module state, not per-conversation, since a catalog belongs to the
// sandbox; useChat fills it on the reachable seam, a label asked of an unread catalog fills it on demand
// (modelLabelFor), and a switch clears it with the scope. Labels and badges are the provider's own words where it has any.

// A live-catalog model option; all fields optional since catalogs vary in how much they report
// (id-only rows render label-only).
export interface ModelOption extends CatalogOption {
    readonly efforts?: readonly string[];
    // The model cannot be asked to answer without thinking, by its provider's own word; absent, nothing has said so.
    readonly alwaysThinks?: boolean;
    readonly description?: string;
    readonly badges?: readonly ModelBadge[];
    // Set where the model may write one-shot jobs (commit messages, titles) and never run a chat turn, and why.
    readonly helperOnly?: HelperOnly;
    // What its endpoint's Reasoning field declares for it (the effort values its template takes, or none), as the daemon
    // resolved it; absent off an endpoint and for a model the field does not profile.
    readonly reasoning?: ResolvedReasoning;
    // The row this id is one thinking level of, which offers that level on its effort meter: listed nowhere a model is
    // picked, and still named where a chat is already pinned to it.
    readonly foldedInto?: string;
    // What it gives back, where its server says (contract models/endpoints/model-kinds.ts); absent means text.
    readonly produces?: readonly string[];
}

// Seeds one slot per native provider; a missing key would silently read as undefined since
// AgentProvider is a bare string. `seed` runs per provider so no two share a mutable value.
export const perProvider = <T>(seed: (provider: NativeProvider) => T): Record<AgentProvider, T> =>
    Object.fromEntries(NATIVE_PROVIDERS.map((provider) => [provider, seed(provider)] as const));

// Daemon-owned model catalog per provider; empty only until the first load.
// Shallow, as every list the daemon answers with is: replaced whole on each read, and read a row at a time by the picker.
export const providerModels = sandboxShallowRef<Record<AgentProvider, ModelOption[]>>(() => perProvider<ModelOption[]>(() => []));
// What each provider serves that writes no text (a decision model, one that draws): kept beside the list above, whose
// every reader takes a row for one a chat can run on.
export const otherModels = sandboxShallowRef<Record<AgentProvider, readonly ModelOption[]>>(() => perProvider<readonly ModelOption[]>(() => []));
// Each provider's daemon-resolved default model id; empty only until the first load.
export const providerDefaultModel = sandboxRef<Record<AgentProvider, string>>(() => perProvider(() => ``));
// Per-provider fetch state, so the picker can show a spinner/retry instead of a silently-empty list.
export type CatalogLoadState = "idle" | "loading" | "loaded" | "error";
export const providerModelsState = sandboxRef<Record<AgentProvider, CatalogLoadState>>(() => perProvider<CatalogLoadState>(() => `idle`));
// The providers whose catalog has answered at least once, with models or a failure. Kept beside the state above, which
// reads `loading` again each time the picker refreshes a list that is already on screen.
export const answeredCatalogs = sandboxShallowRef<ReadonlySet<AgentProvider>>(() => new Set());

// The model a fresh conversation seeds; harness-independent, since codex/grok run the same ids either
// way. Falls back to the live catalog's first entry before the daemon default has loaded.
export const defaultModelFor = (provider: AgentProvider): string => {
    // An unseeded provider key (an ACP agent) has no catalog; the agent owns its own model, so empty rides.
    const live = providerDefaultModel.value[provider] ?? ``;
    if (live !== ``) {
        return live;
    }
    return modelsFor(provider)[0]?.value ?? ``;
};

// The newest version of `modelId`'s own family in this provider's live catalog (claude-opus-5 → claude-opus-5-5), or
// undefined when `modelId` is that version already, is not listed, or the list is not a vendor's. Family and recency
// come from the id (familyOf, compareModelIds), the picker's own grouping, so the "older" a composer warns about is
// the row the picker files under older versions. Only rows a chat may run qualify: a helper-only row is no upgrade.
// Endpoint and ACP providers are left out: a newer local model is a different download, not a newer version.
// `listed` is the list a picker draws where that is not the live one (the browsing catalog, before anything is connected).
export const newerVersionOf = (
    provider: AgentProvider,
    modelId: string,
    listed: readonly ModelOption[] = providerModels.value[provider] ?? [],
): ModelOption | undefined => {
    if (!NATIVE_PROVIDERS.some((native) => native === provider) || modelId === ``) {
        return undefined;
    }
    if (!listed.some((option) => option.value === modelId)) {
        return undefined;
    }
    const family = familyOf(modelId);
    const newest = listed
        .filter((option) => option.helperOnly === undefined && familyOf(option.value) === family)
        .toSorted((left, right) => compareModelIds(left.value, right.value))[0];
    return newest === undefined || compareModelIds(newest.value, modelId) >= 0 ? undefined : newest;
};

const countLabels = (options: readonly ModelOption[]): Map<string, number> => {
    const count = new Map<string, number>();
    for (const option of options) {
        count.set(option.label, (count.get(option.label) ?? 0) + 1);
    }
    return count;
};

const labelWords = (label: string): Set<string> => new Set(label.toLowerCase().split(/[\s()[\],]+/u).filter((word) => word !== ``));

// Whether a label says everything its id does: every word of the humanized id is one of the label's.
const labelCoversId = (label: string, id: string): boolean => {
    const words = labelWords(label);
    return [...labelWords(humanizeModelId(id))].every((word) => words.has(word));
};

// A catalog can publish two ids under the same label: Cursor's `auto`/`auto-smart` both say "Auto", and the Google
// channel names `gemini-4-hydrogen-high` and `gemini-4-hydrogen-tiered-high` alike, along with four ids all called
// "Gemini 3.5 Flash Lite" (2.5 Flash and 2.5 Flash Thinking among them). Appending the raw id told them apart but made
// the longest names in the app ("Gemini 4 Hydrogen (High) (gemini-4-hydrogen-high)"). So among colliding rows, the one
// row whose id the label fully covers keeps the label, and the others read as their own id, humanized ("Gemini 4 Hydrogen
// Tiered High", "Gemini 2.5 Flash Thinking"), which is also the truth where the vendor's label is wrong for them. A label
// that still collides after that falls back to the id in brackets.
const qualifyEach = (options: readonly ModelOption[]): ModelOption[] => {
    const count = countLabels(options);
    const covering = new Map<string, number>();
    for (const option of options) {
        if ((count.get(option.label) ?? 0) > 1 && labelCoversId(option.label, option.value)) {
            covering.set(option.label, (covering.get(option.label) ?? 0) + 1);
        }
    }
    const renamed = options.map((option) =>
        (count.get(option.label) ?? 0) < 2 || (covering.get(option.label) === 1 && labelCoversId(option.label, option.value))
            ? option
            : { ...option, label: humanizeModelId(option.value) },
    );
    const after = countLabels(renamed);
    return renamed.map((option, index) =>
        (after.get(option.label) ?? 0) > 1 ? { ...option, label: `${options[index]?.label ?? option.label} (${option.value})` } : option,
    );
};

// A row folded into another under that row's own name (Google's bare `gemini-4-neon` beside `gemini-4-neon-xhigh`, both
// "Gemini 4 Neon") is never listed beside it, so it keeps the name and takes no part in the collisions: counted, it cost
// the row a picker does list its name ("Gemini 4 Neon Xhigh").
const qualifyCollidingLabels = (options: readonly ModelOption[]): ModelOption[] => {
    const headLabel = new Map(options.map((option) => [option.value, option.label] as const));
    const namedAsHead = (option: ModelOption): boolean => option.foldedInto !== undefined && headLabel.get(option.foldedInto) === option.label;
    const qualified = new Map(qualifyEach(options.filter((option) => !namedAsHead(option))).map((option) => [option.value, option] as const));
    return options.map((option) => qualified.get(option.value) ?? option);
};

// Where a pick of a folded row lands (Google's `gemini-4-neon-high`): the row it folds into, at the level its id named
// where that row offers it, which the translator sends on as the same id (gemini-models.ts foldLevels); a bare family id
// names no level and keeps the chat's own. Undefined for any row a picker lists.
export const foldTargetOf = (provider: AgentProvider, modelId: string): { readonly model: string; readonly effort?: string } | undefined => {
    const catalog = providerModels.value[provider] ?? [];
    const head = catalog.find((option) => option.value === catalog.find((row) => row.value === modelId)?.foldedInto);
    if (head === undefined) {
        return undefined;
    }
    const level = modelId.slice(modelId.lastIndexOf(`-`) + 1);
    return head.efforts?.includes(level) === true ? { model: head.value, effort: level } : { model: head.value };
};

// Model options for internal labels/selections retain the pre-load floor. The disconnected picker reads a separate
// verified platform browsing feed, never this fallback.
export const modelOptionsFor = (provider: AgentProvider): ModelOption[] => {
    const live = providerModels.value[provider] ?? [];
    return qualifyCollidingLabels(live.length > 0 ? live : modelsFor(provider));
};

// Slash commands last published per provider, seeding the composer's `/` popover.
export const providerCommands = sandboxShallowRef<Record<AgentProvider, readonly AgentCommand[]>>(() => perProvider<readonly AgentCommand[]>(() => []));

// Installed ACP agent providers (id + label), loaded alongside accounts/models; empty until the first load.
export const acpProviders = sandboxRef<readonly { id: string; label: string }[]>(() => []);

// Native providers the daemon says can run a turn right now. The account lists answer the same question for anyone
// who may read them; this is the answer for a tier that may drive a turn but not see what the box is signed in as —
// a guest, which was otherwise told to connect a provider this sandbox already holds.
export const nativeReady = sandboxRef<readonly AgentProvider[]>(() => []);

// Installed model endpoints. `kind` distinguishes local weights from a remote server. `beside` names the vendor's
// Models card, which may have a sign-in too (providers.contract.ts).
// `produces` is what it gives back where that is known before its server answers: weights installed to take decisions.
export const endpointProviders = sandboxRef<
    readonly { id: string; label: string; kind: "endpoint" | "localmodel"; beside?: string; produces?: readonly string[] }[]
>(() => []);

/** Whether a chat can run on this provider at all: everything but an endpoint whose model writes no text. */
export const writesText = (provider: AgentProvider): boolean => makes(endpointProviders.value.find((endpoint) => endpoint.id === provider) ?? {}, `text`);

// Models can group a key under its vendor even when there is no subscription to switch to in chat.
export const keyPanelFor = (provider: AgentProvider): NativeProvider | KeyOnlyProvider | undefined => {
    const beside = endpointProviders.value.find((endpoint) => endpoint.id === provider)?.beside;
    return beside !== undefined && isKeyOnlyProvider(beside) ? beside : NATIVE_PROVIDERS.find((native) => native === beside);
};

export const keyedBeside = (provider: AgentProvider): NativeProvider | undefined => {
    const panel = keyPanelFor(provider);
    return panel !== undefined && isKeyOnlyProvider(panel) ? undefined : panel;
};

// The key endpoints filed under one provider, in the daemon's order.
export const keysBeside = (provider: AgentProvider): readonly { readonly id: AgentProvider; readonly label: string }[] =>
    endpointProviders.value.filter((endpoint) => keyPanelFor(endpoint.id) === provider);

// Which glyph stands in for a provider with no brand mark; the one place that decision is made
// (ProviderLogo draws it).
export const providerGlyph = (provider: AgentProvider): "gift" | "cpu" | "server" | "sparkles" => {
    if (isTrialProvider(provider)) {
        return `gift`;
    }
    const endpoint = endpointProviders.value.find((entry) => entry.id === provider);
    if (endpoint !== undefined) {
        return endpoint.kind === `localmodel` ? `cpu` : `server`;
    }
    // An ACP agent or unknown provider: nothing here knows its vendor, so the generic glyph is honest.
    return `sparkles`;
};

// Whether the capability half (the endpoints) has loaded, separately from `accountsLoaded`.
export const endpointsLoaded = sandboxRef(() => false);
// Why the last read of which providers can run failed, while it stays failed: a daemon that answers but refuses it (a
// 5xx) leaves both halves unknown, and a surface that waits on them would otherwise wait in silence.
export const runnableReadFailure = sandboxRef<string | undefined>(() => undefined);

// A vendor's key is named as one ("Anthropic API key"), not by the id its endpoint was filed under, unless a second key
// under the same sign-in needs that id to be told apart, or the owner renamed it, when the name they chose is the one.
// The free trial, which ended on 2026-12-21, keeps its name for the chats that ran on it.
const endpointLabel = (provider: AgentProvider): string | undefined => {
    if (isTrialProvider(provider)) {
        return t(`chat.providerCatalog.freeTrial`);
    }
    const label = endpointProviders.value.find((endpoint) => endpoint.id === provider)?.label;
    const beside = keyPanelFor(provider);
    const vendor = beside === undefined ? undefined : keyBeside(beside);
    const id = endpointIdOf(provider);
    if (beside !== undefined && vendor !== undefined && id !== undefined && keyNamedByDefault(id, vendor.id) && keysBeside(beside).length === 1) {
        return t(`chat.providerCatalog.apiKey`, { vendor: vendor.label });
    }
    return label;
};

// A gone endpoint stored under a vendor's own id ("anthropic"), named as the key it was, as it was named while it was
// here: a chat left on a removed key said "anthropic isn't connected in this sandbox", the id where the vendor belongs.
const goneKeyLabel = (provider: AgentProvider): string | undefined => {
    const id = endpointIdOf(provider);
    const vendor = id === undefined ? undefined : KEY_PROVIDERS.find((entry) => entry.id === id && entry.beside !== undefined)?.label;
    return vendor === undefined ? undefined : t(`chat.providerCatalog.apiKey`, { vendor });
};

// Display label for any provider, falling back through ACP/endpoint name, a gone vendor key's name, a gone endpoint's raw
// id, then the static label. The raw-id rung exists for the spend ledger, which outlives a deleted card.
export const providerDisplayLabel = (provider: AgentProvider): string =>
    acpProviders.value.find((agent) => agent.id === provider)?.label ??
    endpointLabel(provider) ??
    goneKeyLabel(provider) ??
    endpointIdOf(provider) ??
    providerLabel(provider);

/** Who a turn on this provider is sent to, as the subject of a sentence ("Claude", not "Claude Code"). */
export const providerVendor = (provider: AgentProvider): string => PROVIDER_VENDOR[provider as NativeProvider] ?? providerDisplayLabel(provider);

// The name of the API key a provider id runs on, as the reader knows it (providerDisplayLabel), or nothing for a login, a
// local model, or a key since removed: a session card names it where it would name the account that paid.
export const apiKeyName = (provider: AgentProvider): string | undefined =>
    endpointProviders.value.some((endpoint) => endpoint.id === provider && endpoint.kind === `endpoint`) ? providerDisplayLabel(provider) : undefined;

// All locally-run weights read as one provider (used by the picker's rail and the Usage tab's
// legend), including a card that's since been deleted. The trial is excluded: it's a
// daemon-provisioned endpoint, not local weights.
export const LOCAL_MODELS_GROUP = "local-models";

export const isLocalModelProvider = (provider: AgentProvider): boolean =>
    isEndpointProvider(provider) &&
    !isTrialProvider(provider) &&
    (endpointProviders.value.find((endpoint) => endpoint.id === provider)?.kind ?? `localmodel`) === `localmodel`;

// The group a provider reads under: itself, unless it's one of the locally-run models.
export const providerGroup = (provider: AgentProvider): string => (isLocalModelProvider(provider) ? LOCAL_MODELS_GROUP : provider);

// What a group is called; takes a group key, not a provider, since the folded group has no single card.
export const providerGroupLabel = (group: string): string =>
    group === LOCAL_MODELS_GROUP ? t(`chat.providerCatalog.localModels`) : providerDisplayLabel(group);

// A failed catalog read is asked again no sooner than this, however often a render names a model on it.
export const DEMAND_RETRY_MS = 30_000;

// What reads one provider's catalog, registered by the loader (useChat-catalog.ts), which reads this module's state and
// so cannot be imported by it; unset where no loader runs, which leaves an unread catalog's labels to the humanizer.
let catalogReader: ((provider: AgentProvider) => unknown) | undefined;
export const readCatalogsWith = (reader: (provider: AgentProvider) => unknown): void => {
    catalogReader = reader;
};

// When a label last asked for each provider's catalog; plain state, since it is written from inside renders.
const demanded = sandboxValue(() => new Map<AgentProvider, number>());

// Reads the catalog a label found nothing in, when nothing has read it yet or its last read failed. Only native
// providers and endpoints publish one; an ACP agent names its own models.
export const demandCatalog = (provider: AgentProvider): void => {
    const state = providerModelsState.value[provider];
    if (state === `loading` || state === `loaded` || (!NATIVE_PROVIDERS.includes(provider as NativeProvider) && !isEndpointProvider(provider))) {
        return;
    }
    const last = demanded.value.get(provider);
    if (last !== undefined && Date.now() - last < DEMAND_RETRY_MS) {
        return;
    }
    demanded.value.set(provider, Date.now());
    // Off the render that asked: the read writes the load state that render depends on.
    queueMicrotask(() => catalogReader?.(provider));
};

/** Reads a catalog again now, for a person's press: no wait for a failed read to cool. */
export const rereadCatalog = (provider: AgentProvider): void => {
    demanded.value.set(provider, Date.now());
    catalogReader?.(provider);
};

// The one way the app names a model, by its catalog's label; asking of an unread catalog reads it, and until it lands, or
// for an id none lists (a custom pin, a tier alias), the id reads through the contract's humanizeModelId, as daemon-side.
export const modelLabelFor = (provider: AgentProvider, modelId: string): string => {
    if (modelId === ``) {
        return providerDisplayLabel(provider);
    }
    const option = [...modelOptionsFor(provider), ...(otherModels.value[provider] ?? [])].find((entry) => entry.value === modelId);
    if (option !== undefined) {
        return option.label;
    }
    demandCatalog(provider);
    return humanizeModelId(modelId);
};

// Provider tabs for account pickers, derived from PROVIDER_SPECS so a new provider always gets a tab.
export const providerTabs: readonly { value: AgentProvider; label: string }[] = PROVIDER_SPECS.map((spec) => ({
    value: spec.id,
    label: spec.accountLabel,
}));
