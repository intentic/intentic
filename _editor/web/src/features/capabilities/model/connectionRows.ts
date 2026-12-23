import { CAPABILITY_CATEGORIES, type CapabilityCatalogEntry, type CapabilityCategory } from "@intentic/capability-catalog";
import type { CapabilityKind, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { CapabilityConnection, CapabilityConnectionGroup } from "../connect/connected/CapabilityConnections.vue";
import { type ConnectionState, connectionState, connectionTell, hostPresence } from "../../../models/capabilities/connections";
import type { DeviceConnection } from "./deviceConnections";
import { type ConnectionSources, rowFactsOf } from "./rowFacts";
import { categoryLabel, entryDescription, entryName } from "../../../models/capabilities/catalogCopy";
import type { CatalogTile } from "./slices";
import { entryIcon } from "../../../models/capabilities/tiles";
import { t } from "@intentic/ui/i18n";

export type { ConnectionSources } from "./rowFacts";

// What a connection's row says beyond its stored config: its state and its facts line, on the tile that made it and
// in the Connected slice, the inventory of every live connection plus each machine desktop sync alone reaches. Pure
// over the live sources the page reads.

// A connection's state, with a machine's presence read off the roster where it is one.
export const liveState = (entry: CapabilityCatalogEntry, instance: CapabilitySummary, sources: ConnectionSources): ConnectionState =>
    connectionState(entry.kind, instance, entry.kind === `device` ? hostPresence(sources.host(instance.id)) : undefined);

// A row's facts line, on the tile's own list and in the Connected slice alike: the kind's own live facts where it has
// them (rowFacts.ts `ROW_FACTS`), else what its stored config says. Tunnel and disk rows on their tile are drawn by
// <LiveLinkRows>, which reads the live link itself. Not read through kindSlots.ts: the Sandbox map imports this file,
// and the slot registry would bring every pairing dialog into the map's graph.
export const tileRowFacts = (kind: CapabilityKind | undefined, instance: CapabilitySummary, sources: ConnectionSources): string =>
    rowFactsOf(kind, instance, sources);

// Broken, unfinished or signed out: the ranks (connections.ts `connectionState`) that wait on the reader, where a
// connection that is merely off or asleep does not.
const waitsOnReader = (rank: number): boolean => rank <= 1;

// One row per live connection, carrying its category (for grouping) and a haystack of what a reader would actually
// search for: the name they gave it and the address they typed, neither in any tile's prose.
export type ConnectionRow = CapabilityConnection & { readonly category: CapabilityCategory; readonly rank: number; readonly haystack: string };

// A tile answers the filter to its English name and to the one on screen, when the reader's language has another.
const searchedNames = (entry: CatalogTile[`entry`]): string => {
    const name = entryName(entry);
    return name === entry.name ? name : `${entry.name} ${name}`;
};

export const connectionRow = (tile: CatalogTile, instance: CapabilitySummary, sources: ConnectionSources): ConnectionRow => {
    const state = liveState(tile.entry, instance, sources);
    const facts = tileRowFacts(tile.entry.kind, instance, sources);
    // The roster's own word first, where it knows better than the stored status (a PC up only through its distro).
    const reason = state.note ?? instance.status.detail;
    // An unnamed connection took the tile's id; the tile is then the name, and the line below is free for facts.
    const named = instance.id !== tile.entry.id;
    const name = entryName(tile.entry);
    return {
        title: named ? instance.id : name,
        tile: named ? name : undefined,
        about: entryDescription(tile.entry),
        entryId: tile.entry.id,
        id: instance.id,
        logo: tile.entry.logo,
        icon: entryIcon(tile.entry),
        detail: facts,
        state: state.label,
        tone: state.tone,
        busy: state.busy,
        // Only shown where something is outstanding, so a working connection's row stays quiet.
        note: waitsOnReader(state.rank) ? reason : undefined,
        code: waitsOnReader(state.rank) ? instance.status.code : undefined,
        tell: state.vague === true ? reason : connectionTell(instance),
        category: tile.entry.category,
        rank: state.rank,
        haystack: `${instance.id} ${searchedNames(tile.entry)} ${tile.entry.kind} ${facts}`.toLowerCase(),
    };
};

// A machine reached by desktop sync alone, stated on the tile it would be connected on. Its word and colour come from
// the Devices board's own rules; the note is what this tile can't do with it yet.
export const deviceConnectionRow = (tile: CatalogTile, device: DeviceConnection): ConnectionRow => ({
    title: device.title,
    tile: entryName(tile.entry),
    about: entryDescription(tile.entry),
    entryId: tile.entry.id,
    id: device.id,
    logo: tile.entry.logo,
    icon: entryIcon(tile.entry),
    detail: device.detail,
    state: device.state,
    tone: device.tone,
    note: device.note,
    category: tile.entry.category,
    rank: device.rank,
    haystack: `${device.machine} ${searchedNames(tile.entry)} ${tile.entry.kind} ${device.detail}`.toLowerCase(),
});

// Numbered names in the order a person counts them: `x-brand2` before `x-brand10`.
const counted = new Intl.Collator(undefined, { numeric: true });
const byName = (left: { readonly id: string }, right: { readonly id: string }): number => counted.compare(left.id, right.id);

// In the catalog's own order, tile by tile, so one service's accounts stand together and a connection keeps its place
// whatever its state. A synced machine sits with the tile that would connect it; one whose tile this sandbox lacks is
// dropped by the rule that makes tiles exist.
export const connectionRows = (tiles: readonly CatalogTile[], devices: readonly DeviceConnection[], sources: ConnectionSources): ConnectionRow[] =>
    tiles.flatMap((tile) => [
        ...tile.instances.toSorted(byName).map((instance) => connectionRow(tile, instance, sources)),
        ...devices
            .filter((device) => device.entryId === tile.entry.id)
            .toSorted(byName)
            .map((device) => deviceConnectionRow(tile, device)),
    ]);

// What waits on the reader leads, worst first, out of every category at once: left in its category it could sit a
// screen below the fold. The rest stand under the grid's own headings.
export const groupConnections = (rows: readonly ConnectionRow[]): CapabilityConnectionGroup[] => {
    const waiting = rows.filter((row) => waitsOnReader(row.rank)).toSorted((left, right) => left.rank - right.rank);
    const attention = waiting.length === 0 ? [] : [{ label: t(`sandbox.words.needsAttention`), attention: true, rows: waiting }];
    const settled = CAPABILITY_CATEGORIES.flatMap((category) => {
        const grouped = rows.filter((row) => row.category === category.id && !waitsOnReader(row.rank));
        return grouped.length === 0 ? [] : [{ label: categoryLabel(category), attention: false, rows: grouped }];
    });
    return [...attention, ...settled];
};
