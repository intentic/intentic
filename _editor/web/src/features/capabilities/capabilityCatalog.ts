import type { CapabilityRecommendation, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import { computed, type Ref } from "vue";
import { type ConnectionSources, connectionRows, groupConnections } from "./model/connectionRows";
import type { DeviceConnection } from "./model/deviceConnections";
import { type ContributionOf, tileBadges } from "./model/effects";
import {
    activeScopeOf,
    CONNECTED,
    catalogTiles,
    groupTiles,
    matching,
    type RailOptions,
    railScopes,
    sliceDescription,
    tilesAtLevel,
    tilesInScope,
} from "./model/slices";
import { entryHaystack } from "../../models/capabilities/tiles";

// The catalog pane: the rail's slices, the grid a slice and the filter leave, and the Connected slice, which answers
// "what have I got" with the connections themselves, named and stated, rather than as a shorter grid.

export interface CatalogHost {
    readonly entries: Readonly<Ref<readonly CapabilityCatalogEntry[]>>;
    readonly capabilities: Readonly<Ref<readonly CapabilitySummary[]>>;
    readonly recommendationFor: (tile: string) => CapabilityRecommendation | undefined;
    // The slice and the filter, both kept in the URL; the page writes the slice, this reads it.
    readonly scope: Readonly<Ref<string>>;
    readonly search: Readonly<Ref<string>>;
    readonly sources: Readonly<Ref<ConnectionSources>>;
    // Machines desktop sync alone reaches, listed on the tile that would connect them.
    readonly syncOnly: Readonly<Ref<readonly DeviceConnection[]>>;
    readonly contributionOf: ContributionOf;
    // The page's Simple | Advanced level: Simple lists fewer kinds to add (slices.ts ADVANCED_CATEGORIES).
    readonly advanced: Readonly<Ref<boolean>>;
    // How many computers the Devices board holds, for a reader it is offered to; undefined for anyone else.
    readonly machines: Readonly<Ref<RailOptions[`machines`]>>;
    // What is connected is still being read, so which slice an address naming none opens is not known yet.
    readonly reading?: Readonly<Ref<boolean>>;
}

export const useCapabilityCatalog = (host: CatalogHost) => {
    const { entries, capabilities, recommendationFor, scope, search, sources, syncOnly, contributionOf, advanced, machines, reading } = host;
    const tiles = computed(() => catalogTiles(entries.value, capabilities.value, recommendationFor));
    const rail = computed(() => railScopes(tiles.value, { machines: machines.value, advanced: advanced.value }));
    const pinnedScopes = computed(() => rail.value.pinned);
    const categoryScopes = computed(() => rail.value.categories);
    const allScope = computed(() => rail.value.all);
    const activeScope = computed(() => activeScopeOf(rail.value, scope.value));
    const inCategory = computed(() => categoryScopes.value.some((entry) => entry.key === activeScope.value.key));
    // A filter's words find a tile whatever the level; with none, the grid lists what the level lists.
    const listed = computed(() => (search.value.trim() === `` ? tilesAtLevel(tiles.value, advanced.value) : tiles.value));
    const groupedCatalog = computed(() =>
        groupTiles(matching(tilesInScope(listed.value, activeScope.value.key), search.value, (tile) => entryHaystack(tile.entry))),
    );
    const connections = computed(() => connectionRows(tiles.value, syncOnly.value, sources.value));
    const connectionGroups = computed(() => groupConnections(matching(connections.value, search.value, (row) => row.haystack)));
    const showingConnections = computed(() => activeScope.value.key === CONNECTED);
    const nothingMatches = computed(() => (showingConnections.value ? connectionGroups.value.length === 0 : groupedCatalog.value.length === 0));
    // Until then the page describes what it nearly always opens: the catalog's own words stood for a moment, and changed.
    const description = computed(() => sliceDescription(reading?.value === true && scope.value === `` ? CONNECTED : activeScope.value.key));
    return {
        tiles,
        pinnedScopes,
        allScope,
        categoryScopes,
        activeScope,
        inCategory,
        groupedCatalog,
        connectionGroups,
        showingConnections,
        nothingMatches,
        description,
        badgeEffects: (entry: CapabilityCatalogEntry) => tileBadges(entry, contributionOf),
    };
};
