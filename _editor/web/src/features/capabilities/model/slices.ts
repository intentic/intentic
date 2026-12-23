import type { CapabilityRecommendation, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { CAPABILITY_CATEGORIES, type CapabilityCatalogEntry, instancesOf } from "@intentic/capability-catalog";
import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { CapabilityScope } from "../connect/CapabilityRail.vue";
import { categoryHint, categoryLabel } from "../../../models/capabilities/catalogCopy";
import { isConnection } from "../../../models/capabilities/connections";
import { CATEGORY_ICONS } from "../../../models/capabilities/tiles";

// The catalog's slices: every tile with the facts the rail, the grid and the Connected slice read, the rail's rows,
// and which tiles a slice and a filter leave on screen. Pure over the tile list; the page reads the slice off the URL.

// A tile with the facts all three panes read, computed once rather than per tile. Instances ride along so the
// Connected slice need not re-derive them.
export interface CatalogTile {
    readonly entry: CapabilityCatalogEntry;
    readonly instances: readonly CapabilitySummary[];
    readonly connected: number;
    readonly recommendation: CapabilityRecommendation | undefined;
}

// Not a tile: what is no connection (models/capabilities/connections.ts `isConnection`), an older sandbox's link card,
// which the Messages page lists with the contacts, and the two git installs, which Sandbox ▸ Extensions lists and adds
// (2026-12-19). Their entries stay in the catalog: the chat card that pairs two of the owner's sandboxes, an agent's ask
// and an older link still open them.
export const catalogTiles = (
    entries: readonly CapabilityCatalogEntry[],
    capabilities: readonly CapabilitySummary[],
    recommendationFor: (tile: string) => CapabilityRecommendation | undefined,
): CatalogTile[] =>
    entries.filter((entry) => isConnection(entry.kind)).map((entry) => {
        const instances = instancesOf(entry, capabilities);
        return { entry, instances, connected: instances.length, recommendation: recommendationFor(entry.id) };
    });

// The slices the rail offers beyond categories. No slice named (``) is the page's own choice: what is connected, once
// anything is, else the catalog (`activeScopeOf`).
export const ALL = `all`;
export const CONNECTED = `connected`;
export const RECOMMENDED = `recommended`;
// The computers this sandbox reaches: the Devices board, a filter of this page with an address of its own (`/devices`).
// Not `devices`, which is the catalog's category of the tiles that connect one.
export const MACHINES = `machines`;

// Categories only Advanced lists: an MCP server of your own, a model endpoint, a local model. Their tiles still open by
// address, and a filter's words still find them.
export const ADVANCED_CATEGORIES: ReadonlySet<string> = new Set([`extend`]);

const scopeOf = (key: string, label: string, icon: IconName, subset: readonly { connected: number }[]): CapabilityScope => ({
    key,
    label,
    icon,
    total: subset.length,
    connected: subset.filter((tile) => tile.connected > 0).length,
});

export interface RailScopes {
    // The catalog's head, every tile there is to connect, above its categories.
    readonly all: CapabilityScope;
    // What is here, each row only once it holds something, not as a promise of an empty page: Connected, the Devices
    // board, Recommended.
    readonly pinned: readonly CapabilityScope[];
    // A category with no tiles is not a row; several stay empty until the extension that fills them is enabled.
    readonly categories: readonly CapabilityScope[];
}

export interface RailOptions {
    /** How many computers the Devices board holds, unknown until they are read; undefined for a reader it is not offered to. */
    readonly machines?: { readonly count: number | undefined } | undefined;
    /** Whether the page is at Advanced, which lists the categories only it lists. */
    readonly advanced?: boolean;
}

/** The tiles the page's level lists: Simple leaves out the categories only Advanced lists. */
export const tilesAtLevel = (tiles: readonly CatalogTile[], advanced: boolean): readonly CatalogTile[] =>
    advanced ? tiles : tiles.filter((tile) => !ADVANCED_CATEGORIES.has(tile.entry.category));

export const railScopes = (allTiles: readonly CatalogTile[], { machines, advanced = true }: RailOptions = {}): RailScopes => {
    const tiles = tilesAtLevel(allTiles, advanced);
    const all = scopeOf(ALL, t(`capabilities.slices.all`), `bolt`, tiles);
    // Every connection, whatever the level: Simple narrows what there is to add, never what is there.
    const connected = allTiles.filter((tile) => tile.connected > 0);
    const recommended = tiles.filter((tile) => tile.recommendation !== undefined);
    // Counts connections, not tiles: one tile can hold several (two Reddit accounts, three SSH boxes).
    const connections = connected.reduce((total, tile) => total + tile.connected, 0);
    const pinned: CapabilityScope[] = [];
    if (connected.length > 0) {
        // Counts connections so its number matches the list it opens; `tiles` keeps the capability count for the tooltip.
        pinned.push({
            key: CONNECTED,
            label: t(`capabilities.capabilities.connected2`),
            icon: `check-circle`,
            total: connections,
            connected: connections,
            tiles: connected.length,
        });
    }
    // Always there for a reader it is offered to, empty or not: the board is where a first computer is added.
    if (machines !== undefined) {
        pinned.push({
            key: MACHINES,
            label: t(`sandbox.words.devicesSection`),
            icon: `desktop`,
            total: machines.count,
            connected: machines.count ?? 0,
            counts: t(`capabilities.capabilityRail.computers`),
        });
    }
    if (recommended.length > 0) {
        pinned.push(scopeOf(RECOMMENDED, t(`capabilities.slices.recommended`), `sparkles`, recommended));
    }
    const categories = CAPABILITY_CATEGORIES.flatMap((category) => {
        const subset = tiles.filter((tile) => tile.entry.category === category.id);
        return subset.length === 0 ? [] : [scopeOf(category.id, categoryLabel(category), CATEGORY_ICONS[category.id], subset)];
    });
    return { all, pinned, categories };
};

// No slice named, an unknown one (a stale link, Connected once empty, a category Simple does not list) falls back to
// Connected while anything is connected, else to the catalog, rather than a blank grid.
export const activeScopeOf = (scopes: RailScopes, key: string): CapabilityScope =>
    [...scopes.pinned, scopes.all, ...scopes.categories].find((scope) => scope.key === key && scope.key !== MACHINES) ??
    scopes.pinned.find((scope) => scope.key === CONNECTED) ??
    scopes.all;

// Tiles a slice covers; Connected renders them as connection rows instead (connectionRows). Anything else is a category.
export const tilesInScope = (tiles: readonly CatalogTile[], key: string): readonly CatalogTile[] => {
    if (key === ALL) {
        return tiles;
    }
    if (key === CONNECTED) {
        return tiles.filter((tile) => tile.connected > 0);
    }
    if (key === RECOMMENDED) {
        return tiles.filter((tile) => tile.recommendation !== undefined);
    }
    return tiles.filter((tile) => tile.entry.category === key);
};

// The filter's text against each item's haystack, case-blind; an empty filter keeps everything.
export const matching = <T>(items: readonly T[], search: string, haystack: (item: T) => string): readonly T[] => {
    const needle = search.trim().toLowerCase();
    return needle === `` ? items : items.filter((item) => haystack(item).includes(needle));
};

// Tiles grouped into display sections in category order; empty sections dropped, derived tiles ordered first.
export const groupTiles = (tiles: readonly CatalogTile[]): { readonly label: string; readonly entries: readonly CatalogTile[] }[] =>
    CAPABILITY_CATEGORIES.flatMap((category) => {
        const entries = tiles.filter((tile) => tile.entry.category === category.id);
        return entries.length === 0 ? [] : [{ label: categoryLabel(category), entries }];
    });

// Read when drawn, not at import, so a language switch reaches them.
const sliceDescriptions = () => ({
    [CONNECTED]: t(`capabilities.slices.connectedDescription`),
    [RECOMMENDED]: t(`capabilities.slices.recommendedDescription`),
});

// The page's description follows the active slice, or the category's hint, or falls back to the catalog blurb.
export const sliceDescription = (key: string): string => {
    const category = CAPABILITY_CATEGORIES.find((candidate) => candidate.id === key);
    const descriptions: Readonly<Record<string, string | undefined>> = sliceDescriptions();
    return descriptions[key] ?? (category === undefined ? t(`capabilities.slices.catalogDescription`) : categoryHint(category));
};
