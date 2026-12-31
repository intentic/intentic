import { contributedEntryOf, extensionIdOf, extensionTitleOf } from "@intentic/extension-manifest";
import type { RegistryEntry } from "@intentic/registry";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { ENVIRONMENT, rpcKey } from "../../lib/queryKeys";
import { codeRevisionOf } from "./codeRevision";
import { extensionsLoaded, extensionsReconciling, loadedCommits, loadedListAt } from "../../extension-host/loader";
import { type ExtensionHostStatus, extensionStatuses } from "../../workbench/views/extensionStatuses";
import { type ExtensionFacet, facetsOf, searchTextOf } from "./extensionFacets";
import { type ExtensionPlacement, placementOf } from "./extensionPlacement";
import { backendState, type ExtensionState, extensionState, stoppedState } from "./extensionState";
import { useCapabilities } from "../../models/capabilities/useCapabilities";
import { useExtensions } from "../../models/extensions/useExtensions";
import { useRegistry } from "./useRegistry";
import { t } from "@intentic/ui/i18n";

// Extensions tab's row model: joins the daemon's list, the extension host's per-browser statuses, and configured
// capabilities into one row, computed once instead of per render inside the row component.

export interface ExtensionEntry {
    readonly extension: ExtensionSummary;
    /** What it is called, everywhere it is listed. */
    readonly title: string;
    /** What it does, in a line; absent when neither its manifest nor its registry listing says. */
    readonly description: string | undefined;
    /** Where it shows up, in reader-facing words. */
    readonly facets: readonly ExtensionFacet[];
    readonly state: ExtensionState;
    /** The host's explanation of a non-nominal state: the engines mismatch, the activate() error, the drift. */
    readonly detail: string | undefined;
    /** Whether the sandbox moved it apart from the others or stopped it, and why. */
    readonly placement: ExtensionPlacement | undefined;
    /** Configured connections added from this extension's cards: they lose their card if it goes off, and go with it if it is removed. */
    readonly dependents: readonly CapabilitySummary[];
    /** Everything the filter box may match on, pre-lowercased. */
    readonly search: string;
}

// A blocked advisory or unhealthy update outranks both halves, always pinning the row to attention.
const registryStateOf = (extension: ExtensionSummary): ExtensionState | undefined => {
    if (extension.advisory !== undefined) {
        return { label: t(`shared.blocked`), variant: `danger`, badge: true, attention: true };
    }
    if (extension.health?.state === `unhealthy`) {
        return {
            label:
                extension.health.autoReverted === true
                    ? t(`extensions.useExtensionList.updateRolledBack`)
                    : t(`extensions.useExtensionList.updateUnhealthy`),
            variant: `warning`,
            badge: true,
            attention: true,
        };
    }
    return undefined;
};

// The registry's reason for the state above, when it set one.
const registryDetailOf = (extension: ExtensionSummary): string | undefined => {
    if (extension.advisory !== undefined) {
        return t(`extensions.useExtensionList.blockedByRegistry`, { reason: extension.advisory.reason });
    }
    return extension.health?.state === `unhealthy` ? extension.health.detail : undefined;
};

// A declaration the sandbox refused at load (a listener another extension owns): the rest runs, so it outranks a
// fine-reading row but not a failure of either half.
const refusedStateOf = (problems: readonly string[], uiState: ExtensionState, backend: ExtensionState | undefined): ExtensionState | undefined =>
    problems.length > 0 && !uiState.attention && backend?.attention !== true
        ? { label: t(`extensions.extensionState.declarationRefused`), variant: `warning`, badge: true, attention: true }
        : undefined;

// How it runs and why it doesn't, each in words: the registry's verdict first, then that the sandbox stopped it, then a
// refused declaration, then whichever half is worse, the UI's state escalated to the backend's when the backend failed
// while the UI still reads fine.
const standingOf = (extension: ExtensionSummary, status: ExtensionHostStatus | undefined): Pick<ExtensionEntry, "state" | "detail" | "placement"> => {
    const placement = placementOf(extension);
    const stopped = placement?.stopped === true;
    const uiState = extensionState(status);
    const backend = backendState(extension.backend);
    const problems = extension.problems ?? [];
    const refused = refusedStateOf(problems, uiState, backend);
    const escalated = uiState.attention ? undefined : backend;
    return {
        placement,
        state: registryStateOf(extension) ?? (stopped ? stoppedState() : undefined) ?? refused ?? escalated ?? uiState,
        detail:
            registryDetailOf(extension) ??
            (stopped ? placement.line : undefined) ??
            (refused === undefined ? undefined : problems.join(` `)) ??
            (escalated === undefined ? undefined : extension.backend?.detail) ??
            status?.detail ??
            extension.backend?.detail,
    };
};

const entryOf = (
    extension: ExtensionSummary,
    status: ExtensionHostStatus | undefined,
    listing: RegistryEntry | undefined,
    capabilities: readonly CapabilitySummary[],
): ExtensionEntry => {
    const { manifest } = extension;
    const title = extensionTitleOf({ title: manifest.title ?? listing?.title, name: manifest.name });
    const description = manifest.description ?? listing?.description;
    const facets = facetsOf(manifest);
    const contributions = manifest.contributes?.capabilities ?? [];
    return {
        extension,
        title,
        description,
        facets,
        ...standingOf(extension, status),
        // Every contributed kind, not just cli: a browser account or an enrolled machine added from one of this
        // extension's cards depends on it exactly as much, and loses more when it goes.
        dependents: capabilities.filter((capability) => contributedEntryOf(contributions, capability) !== undefined),
        search: searchTextOf(manifest, facets, [title, description]),
    };
};

export function useExtensionList() {
    const queryClient = useQueryClient();
    const {
        extensions,
        invalid,
        pending,
        setEnabled,
        startAgain,
        approve,
        create,
        remove,
        clearDev,
        checkUpdates,
        updatesCheckedAt,
        listedAt,
        loaded,
        error,
    } = useExtensions();
    const { capabilities } = useCapabilities();
    // What the registry says of an extension whose own manifest predates saying it (`title`, `description`): observed, so
    // this list never waits on the registry or clones it.
    const { entries: listings } = useRegistry({ read: false });

    // Removal empties three caches beyond the extension list: the capability grid loses the entries added from its
    // cards, the secrets inventory loses the credentials those held, and the image overlay loses whatever layer it
    // baked. It lives here rather than in useExtensions because this is the composable that already joins the two
    // lists — and because useExtensions is mounted in places that have no query client at all.
    const removeExtension = async (id: string) => {
        const removed = await remove(id);
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: rpcKey(`capabilities.list`) }),
            queryClient.invalidateQueries({ queryKey: rpcKey(`secrets.inventory`) }),
            queryClient.invalidateQueries({ queryKey: ENVIRONMENT.of() }),
        ]);
        return removed;
    };

    // Whether the list on screen can say what changed since the host loaded: read after the pass's own read (a hydrated
    // one is from a previous visit, and may name commits or extensions since replaced), and no pass running, since
    // then the list is merely ahead of the pass about to catch up with it.
    const aheadOfHost = computed(() => extensionsLoaded.value && !extensionsReconciling.value && listedAt.value > loadedListAt.value);

    // Rows whose loaded bundle lags the daemon's already-updated checkout, or a rebuilt source checkout running in its
    // place (dev mode); a host reload here picks it up.
    const updatedSinceLoaded = computed(() =>
        aheadOfHost.value
            ? extensions.value.filter((extension) => {
                  const running = loadedCommits.value.get(extension.id);
                  return extension.source === `installed` && extension.enabled && running !== undefined && running !== codeRevisionOf(extension);
              })
            : [],
    );

    // Rows the last load pass never saw: installed or approved from an agent or another tab since this page loaded its
    // extensions.
    const installedSinceLoaded = computed(() =>
        aheadOfHost.value ? extensions.value.filter((extension) => extension.enabled && !loadedCommits.value.has(extension.id)) : [],
    );

    const entries = computed<ExtensionEntry[]>(() => {
        const statuses = new Map(extensionStatuses.value.map((status) => [status.id, status]));
        const listed = new Map(listings.value.map((listing) => [listing.name, listing]));
        return extensions.value
            .map((extension) =>
                entryOf(extension, statuses.get(extension.id), listed.get(extensionIdOf(extension.manifest)), capabilities.value),
            )
            .toSorted((left, right) => left.title.localeCompare(right.title));
    });

    // Extensions running but absent from the daemon's list (loader's unlisted path); shown in a group of their own.
    const unlisted = computed(() => {
        // Before the list has answered, everything running is absent from it, and the tab wore an alarm for each.
        if (loaded.value.state === `waiting`) {
            return [];
        }
        const listed = new Set(extensions.value.map((extension) => extension.id));
        return extensionStatuses.value.filter((status) => !listed.has(status.id));
    });

    return {
        entries,
        invalid,
        pending,
        unlisted,
        setEnabled,
        startAgain,
        approve,
        create,
        remove: removeExtension,
        clearDev,
        checkUpdates,
        updatesCheckedAt,
        updatedSinceLoaded,
        installedSinceLoaded,
        loaded,
        error,
    };
}
