import type { CapabilityCatalogEntry } from "@intentic/capability-catalog";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { machineAway, neverPaired } from "../../../../models/capabilities/connections";
import { isDefaultName, suggestName } from "../../../../models/capabilities/tiles";

// The devices a person can add, and the card each is paired through. A card is made the moment a kind is picked, under
// its tile's own name (`windows`), because a pairing is minted for a card: nobody is asked to name a computer they have
// not connected yet, and it takes its own name when it says it (useAddDevice.ts).

// The kinds of tile that are a device of the person's own; a browser on one is added in Connections.
const KINDS = new Set([`device`, `phone`]);

// Computers before what fits a pocket or a wrist; a tile an extension brings that is not named here goes last.
const ORDER = [`windows`, `linux`, `android`, `wearos`];
const rank = (entry: CapabilityCatalogEntry): number => (ORDER.includes(entry.id) ? ORDER.indexOf(entry.id) : ORDER.length);

/** The catalog's devices, in the order they are offered. */
export const deviceKinds = (entries: readonly CapabilityCatalogEntry[]): CapabilityCatalogEntry[] =>
    entries.filter((entry) => KINDS.has(entry.kind)).toSorted((a, b) => rank(a) - rank(b));

export interface DraftCard {
    readonly id: string;
    /** No card of this name exists yet. */
    readonly fresh: boolean;
}

/**
 * The card a new device of this kind is paired through: one still under the tile's own name that nothing ever paired
 * with, which is what a page closed halfway leaves behind, else a new one under the first free name. `spoken` names the
 * cards whose pairing is out on its way to a computer: a second one must not be sent to the same card.
 */
export const draftCard = (entry: CapabilityCatalogEntry, cards: readonly CapabilitySummary[], spoken: ReadonlySet<string>): DraftCard => {
    const left = cards.find(
        (card) =>
            card.kind === entry.kind &&
            card.config[`platform`] === entry.id &&
            isDefaultName(entry.id, card.id) &&
            neverPaired(card.kind, card) &&
            !machineAway(card) &&
            !spoken.has(card.id),
    );
    // A card still being written is not among the cards yet, and its name is taken all the same.
    const named = [...cards, ...[...spoken].map((id) => ({ id }))];
    return left === undefined ? { id: suggestName(entry, named), fresh: true } : { id: left.id, fresh: false };
};
