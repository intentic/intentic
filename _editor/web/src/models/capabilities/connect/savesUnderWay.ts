import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { type ConnectRun, isAdding } from "./connectRun";
import { operationsUnder } from "../../../workbench/operations/operations";

// THE CONNECTIONS BEING MADE RIGHT NOW, as the lists read them (2026-12-23). The daemon lists a connection the moment it
// is stored, which is before its add has finished: a list drawn straight from it showed the new connection as an
// unfinished one ("Needs setup") beside the form still making it, and with a stale `?edit=` in the address turned that
// form into the half-made row's settings under the reader's hands. So the tile leaves it out until its save ends, its
// draft row standing for it, and everywhere else it reads as on its way.

const SCOPE = `capabilities`;
const SAVE = /^capabilities\/([^/]+)\/save$/u;

/** The adds running, by the tile each is on. */
export const addsUnderWay = (): ReadonlyMap<string, ConnectRun> =>
    new Map(
        operationsUnder<void, never, ConnectRun>(SCOPE).flatMap(({ key, state, progress }) => {
            const tile = SAVE.exec(key)?.[1];
            return tile === undefined || state !== `running` || !isAdding(progress) ? [] : [[tile, progress] as const];
        }),
    );

const idsOf = (adds: ReadonlyMap<string, ConnectRun>): ReadonlySet<string> => new Set([...adds.values()].map(({ id }) => id));

/** The connections that exist to act on: a tile's own list, without the one its draft row is still making. */
export const settledOnes = (capabilities: readonly CapabilitySummary[], adds: ReadonlyMap<string, ConnectRun>): readonly CapabilitySummary[] => {
    const making = idsOf(adds);
    return making.size === 0 ? capabilities : capabilities.filter(({ id }) => !making.has(id));
};

const ON_ITS_WAY: CapabilitySummary[`status`] = { state: `pending`, settling: true };

// One still being asked about is not stored yet, so it is drawn from its tile: the answers a tile fixes (`provider`) are
// what ties a connection to it (capability-catalog `instancesOf`).
const unstored = ({ kind, fields }: CapabilityCatalogEntry, { id }: ConnectRun): CapabilitySummary => ({
    id,
    kind,
    status: ON_ITS_WAY,
    config: Object.fromEntries(fields.flatMap(({ key, value }) => (value === undefined ? [] : [[key, value]]))),
    secrets: [],
});

/** Every connection, the ones being made as on their way from the press on, whatever the daemon said of them half way through. */
export const withOnesUnderWay = (
    capabilities: readonly CapabilitySummary[],
    adds: ReadonlyMap<string, ConnectRun>,
    entries: readonly CapabilityCatalogEntry[],
): readonly CapabilitySummary[] => {
    if (adds.size === 0) {
        return capabilities;
    }
    const making = idsOf(adds);
    const listed = new Set(capabilities.map(({ id }) => id));
    return [
        ...capabilities.map((capability) => (making.has(capability.id) ? { ...capability, status: ON_ITS_WAY } : capability)),
        ...entries.flatMap((entry) => {
            const run = adds.get(entry.id);
            return run === undefined || listed.has(run.id) ? [] : [unstored(entry, run)];
        }),
    ];
};
