import { ladderIsEmpty, ladderPins, roleLadder } from "@intentic/sandbox-contract/models/model-setups";
import type { AgentProvider, ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import { isEndpointProvider } from "@intentic/sandbox-contract/models/agent-catalog";
import { NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import { jobPins, openingRung, readyChain, rungAccounts, rungModel } from "@intentic/sandbox-contract/models/model-pins";
import { useNow } from "@intentic/ui/async";
import { computed, type ComputedRef, watchEffect } from "vue";
import { useModelRoles } from "../jobs/useModelRoles";
import { useSandboxSettings } from "../sandbox/useSandboxSettings";
import { accessKnown, providerReady, signInsKnown } from "./access";
import { connectedAccountIds, modelChoiceLabel } from "./modelPins";
import { answeredCatalogs, DEMAND_RETRY_MS, demandCatalog, endpointProviders, otherModels, providerModels, providerModelsState, rereadCatalog } from "./providerCatalog";
import { modelCapacity } from "./usage/usageStatus";

// Which models one job will run, and in what order, mirroring the daemon's own rule (contract
// model-pins.ts) for naming the model on a button, drawing settings rows, and showing fallbacks. One
// composable parameterised by role rather than two near-identical ones, since role now declares what
// differed (model-roles.ts).

// Every native provider and configured endpoint, with whether a turn on it can send and the models it can run a turn on,
// as far as its catalog has been read: readyChain takes a pin verbatim, but a preset setup is worked out from these
// (contract model-setups.ts), as the daemon works it out from the same catalogs. Exported so role models and the
// settings page resolve over the same providers. Its accounts once read, so an entry naming one that is gone is stepped
// over here as the run steps over it (contract readyChain); unread, no entry's account is judged.
export const roleSources = computed(() =>
    [...NATIVE_PROVIDERS, ...endpointProviders.value.map((endpoint) => endpoint.id)].map((provider) => {
        const offered = (providerModels.value[provider] ?? []).filter((option) => option.helperOnly === undefined && option.foldedInto === undefined);
        return {
            provider,
            ready: providerReady(provider),
            models: offered.map((option) => option.value),
            efforts: Object.fromEntries(offered.flatMap((option) => (option.efforts === undefined ? [] : [[option.value, option.efforts] as const]))),
            produces: Object.fromEntries(
                [...offered, ...(otherModels.value[provider] ?? [])].flatMap((option) => (option.produces === undefined ? [] : [[option.value, option.produces] as const])),
            ),
            installed: endpointProviders.value.some((endpoint) => endpoint.id === provider && endpoint.kind === `localmodel`),
            accounts: accessKnown.value ? connectedAccountIds(provider) : undefined,
        };
    }),
);

/**
 * Reads the catalogs a list's entries on the latest of their line are resolved against (contract withLatest); a list of
 * exact models reads nothing. Until one lands, its entries stand on the model they were stored with.
 */
export const readLatestCatalogs = (pins: readonly ModelPin[]): void => {
    for (const pin of pins) {
        if (pin.latest === true) {
            demandCatalog(pin.provider);
        }
    }
};

// Reads every connected provider's catalog that nothing has read yet, for a preset to be worked out from; a catalog
// already read or loading is left alone (demandCatalog). It sees who is connected as it is called, so it belongs in
// something that runs again when that changes: a computed, or useConnectedCatalogs below.
export const readConnectedCatalogs = (): void => {
    for (const source of roleSources.value) {
        if (source.ready) {
            demandCatalog(source.provider);
        }
    }
};

/**
 * Keeps every connected provider's catalog read for as long as the caller is mounted: the ones connected now, each one
 * whose accounts land later, and one whose read failed, asked again once that has cooled. `wanted` holds it off until
 * something needs the lists.
 *
 * (2026-12-31) The Jobs page asked once, as it opened. Loaded at its own address, as after a rebuild, no account had been
 * read yet, so no provider was connected and nothing was asked: its presets listed whichever provider the open chat was
 * on and left the other five out.
 */
export const useConnectedCatalogs = (wanted: () => boolean = () => true): void => {
    const failing = computed(() => wanted() && unreadProviders.value.length > 0);
    const again = useNow(failing, DEMAND_RETRY_MS);
    watchEffect(() => {
        if (wanted() && again.value > 0) {
            readConnectedCatalogs();
        }
    });
};

// What a preset is worked out from: the connected providers, less the endpoints, which none suggests (contract presetPins).
const presetSources = computed(() => roleSources.value.filter(({ provider, ready }) => ready && !isEndpointProvider(provider)));

/**
 * Whether a preset worked out now could still gain models: who is signed in is unread, or a connected provider's catalog
 * has yet to answer for the first time. A list drawn or saved before then is a part of one.
 */
export const catalogsReading = computed(() => !signInsKnown.value || presetSources.value.some(({ provider }) => !answeredCatalogs.value.has(provider)));

/** The connected providers whose catalog could not be read, which a preset leaves out until it can. */
export const unreadProviders = computed<readonly AgentProvider[]>(() =>
    presetSources.value.flatMap(({ provider, models }) => (models.length === 0 && providerModelsState.value[provider] === `error` ? [provider] : [])),
);

/** Asks for those again at once. */
export const rereadUnread = (): void => unreadProviders.value.forEach(rereadCatalog);

// The pin a ready chain opens on, judged over this browser's account rows, readings and refusals by the same verdict the
// daemon routes by (contract openingRung over fleetCapacity), so the job's button names the model its run will use. An
// entry naming its account is judged on that account alone (rungAccounts), as the run judges it.
export const openingPin = (chain: readonly ModelPin[], now: number): ModelPin | undefined =>
    openingRung(chain, (rung) => modelCapacity(rung.provider, rungModel(rung), now, rungAccounts(rung)));

export interface RoleModel {
    // Pins this job may run, in daemon try-order, minus gone accounts; empty is a real state, not an error.
    readonly chain: ComputedRef<readonly ModelPin[]>;
    // The pin the job opens on: the first rung the capacity verdict does not call spent, as the daemon routes it
    // (contract openingRung), else the head. Undefined means the caller's own floor answers instead.
    readonly choice: ComputedRef<ModelPin | undefined>;
    readonly label: ComputedRef<string | undefined>;
    // The rest of the chain, for the line describing what happens if that one is out.
    readonly fallbackLabels: ComputedRef<readonly string[]>;
    // The list the job's setup runs on, as written or as a preset is worked out today. Empty while settings load.
    readonly pinned: ComputedRef<readonly ModelPin[]>;
}

export function useRoleModel(role: ModelRole): RoleModel {
    const { settings } = useSandboxSettings();
    // An extension's job (`pipeline-fix`) resolves by id like the sandbox's own; in a sandbox that never placed its jobs
    // its declaration says which setup it runs on, as the daemon reads it (useModelRoles.ts).
    const { roles } = useModelRoles();
    const suggested = computed(() => roles.value?.find((entry) => entry.id === role)?.setup);
    // Settings not loaded yet means no answer, not a guess, since a wrong name would flash on every button.
    const ladder = computed(() => (settings.value === undefined ? undefined : roleLadder(settings.value, role, suggested.value)));
    const pinned = computed<readonly ModelPin[]>(() => {
        if (ladder.value === undefined) {
            return [];
        }
        if (ladder.value.kind === `preset`) {
            readConnectedCatalogs();
        } else {
            readLatestCatalogs(ladder.value.pins);
        }
        return ladderPins(ladder.value, roleSources.value);
    });
    // The models of its setup the job can use, a decision model ahead of them where it takes one (contract jobPins).
    const chain = computed<readonly ModelPin[]>(() =>
        ladder.value === undefined || ladderIsEmpty(ladder.value) ? [] : readyChain(roleSources.value, jobPins(role, pinned.value, roleSources.value)),
    );
    // A minute clock, so a spent rung's reopening moves the choice back when the daemon's verdict moves it, not at the
    // next unrelated change.
    const now = useNow(true, 60_000);
    const choice = computed(() => openingPin(chain.value, now.value));
    return {
        chain,
        choice,
        label: computed(() => (choice.value === undefined ? undefined : modelChoiceLabel(choice.value))),
        fallbackLabels: computed(() => chain.value.filter((rung) => rung !== choice.value).map(modelChoiceLabel)),
        pinned,
    };
}
