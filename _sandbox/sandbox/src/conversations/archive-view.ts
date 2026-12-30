import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { byFiled, mergedByFiled } from "@intentic/sandbox-contract/models/archive-copy";
import { kinOf, placesOf } from "@intentic/sandbox-contract/models/board/places";
import type { BoardPlace } from "@intentic/sandbox-contract/schemas/agent-board";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { Viewer } from "../auth/actor.js";
import { framedSummary } from "../auth/fleet-scope.js";
import { loopTurns } from "../seams/loop-turns.js";
import type { ArchiveSource } from "./registry/agents-registry.js";
import { type RosterCard, samePlace } from "./registry/projection/board-places.js";

/* THE ARCHIVE AS ONE READER IS SHOWN IT, kept up between their reads. Each read looks only at the cards the registry says
 * may have moved since the last one (registry/archive-journal.ts), and at the few that can move with nothing said, so what
 * a read costs follows what changed and not how much is filed.
 *
 * A card counts as moved when what THIS reader is shown of it did: a member who marked everything read moves no one
 * else's. The revision it moved at is what a reader holding an earlier copy is answered by (`since`). */

/** One card as the reader is shown it, and the revision of this view it came to read so at. */
export interface ShownCard {
    readonly id: string;
    readonly archivedAt: number | undefined;
    // Framed for the reader, before its place is on it.
    readonly framed: AgentSummary;
    readonly board: BoardPlace | undefined;
    readonly at: number;
}

interface HeldCard extends ShownCard {
    // What it was framed from, to tell a card that did not move without framing it again.
    source: RosterCard;
    readonly kin: readonly string[];
}

/** What a reader is answered: the whole archive, or with `since` only what moved in the copy they named. */
export interface ArchiveRead {
    readonly tag: string;
    readonly since?: string;
    readonly cards: readonly ShownCard[];
    readonly gone: readonly string[];
}

export interface ArchiveView {
    /** Rejects once a pass has failed, and from then on: a view left half way is not read again. */
    readonly read: (since: string | undefined) => Promise<ArchiveRead>;
    readonly size: () => number;
}

// How many conversations that left the archive are remembered as gone; whoever holds a copy older than that reads whole.
const GONE_KEPT = 2048;

// How many cards are placed at once. A family is never cut, and most are a card or two.
const PLACED_AT_ONCE = 100;

// A card that can read differently with nothing written anywhere: a private one, whose grants run out by the clock, and
// one that names the conversation which took its work out, by whatever title that has now.
const movesUnsaid = ({ seal, landedPresence }: RosterCard): boolean => seal !== undefined || landedPresence !== undefined;

export const archiveView = (archive: ArchiveSource, viewer: Viewer): ArchiveView => {
    // Names this view and no other: another reader's, or the one a restart built anew, never answers to it.
    const copy = randomUUID();
    const held = new Map<string, HeldCard>();
    // The held cards each name joins to it (places.ts kinOf).
    const named = new Map<string, Set<string>>();
    const unsaid = new Set<string>();
    // The registry's journal as far as this view has read it; undefined before its first pass.
    let version: number | undefined;

    // What a read answers from, changed only as a pass ends.
    let shown: readonly HeldCard[] = [];
    let rev = 0;
    const gone = new Map<string, number>();
    let goneSince = 0;

    const put = (id: string, card: HeldCard | undefined): void => {
        for (const name of held.get(id)?.kin ?? []) {
            named.get(name)?.delete(id);
        }
        held.delete(id);
        unsaid.delete(id);
        if (card === undefined) {
            return;
        }
        held.set(id, card);
        for (const name of card.kin) {
            named.set(name, (named.get(name) ?? new Set()).add(id));
        }
        if (movesUnsaid(card.source)) {
            unsaid.add(id);
        }
    };

    const suspects = (): Iterable<string> => {
        const moved = version === undefined ? undefined : archive.since(version);
        return moved === undefined ? new Set([...archive.ids(), ...held.keys()]) : new Set([...moved, ...archive.restless(), ...unsaid]);
    };

    // The card as it reads now, laid over the held one. Answers the names it is joined by where it reads otherwise.
    const looked = (id: string, now: number, at: number): readonly string[] | undefined => {
        const source = archive.card(id);
        const before = held.get(id);
        if (source === before?.source && source?.seal === undefined) {
            return undefined;
        }
        const framed = source === undefined ? undefined : framedSummary(viewer, source, now);
        if (source === undefined || framed === undefined) {
            put(id, undefined);
            return before === undefined ? undefined : [id, ...before.kin];
        }
        if (before !== undefined && isDeepStrictEqual(before.framed, framed)) {
            before.source = source;
            return undefined;
        }
        const kin = kinOf(framed);
        put(id, { id, archivedAt: framed.archivedAt, source, framed, board: undefined, kin, at });
        return [id, ...(before?.kin ?? []), ...kin];
    };

    // The held cards these names reach, a family at a time: every card whose place is read off another's is in its family.
    function* families(names: Iterable<string>): Generator<readonly HeldCard[]> {
        const met = new Set<string>();
        for (const first of names) {
            const family: HeldCard[] = [];
            // Grows as it is walked: each name reached is met once.
            const reached = new Set(met.has(first) ? [] : [first]);
            for (const name of reached) {
                met.add(name);
                const card = held.get(name);
                if (card !== undefined) {
                    family.push(card);
                }
                card?.kin.forEach((kin) => reached.add(kin));
                named.get(name)?.forEach((id) => reached.add(id));
            }
            yield family;
        }
    }

    const pass = async (): Promise<void> => {
        const turn = loopTurns();
        const now = Date.now();
        // Read before any card is, so one that moves while the pass is under way is looked at again by the next.
        const upTo = archive.version();
        const at = rev + 1;
        const moved = new Set<string>();
        const names = new Set<string>();
        for (const id of suspects()) {
            await turn();
            const joined = looked(id, now, at);
            if (joined !== undefined) {
                moved.add(id);
                joined.forEach((name) => names.add(name));
            }
        }
        const place = (cards: readonly HeldCard[]): void => {
            const places = placesOf(cards.map((card) => card.framed));
            for (const card of cards) {
                const board = places.get(card.id);
                if (board !== undefined && !samePlace(board, card.board)) {
                    held.set(card.id, { ...card, board, at });
                    moved.add(card.id);
                }
            }
        };
        let unplaced: HeldCard[] = [];
        for (const family of families(names)) {
            unplaced.push(...family);
            if (unplaced.length >= PLACED_AT_ONCE) {
                await turn();
                place(unplaced);
                unplaced = [];
            }
        }
        place(unplaced);
        settle(moved, at);
        version = upTo;
    };

    const settle = (moved: ReadonlySet<string>, at: number): void => {
        if (moved.size === 0) {
            return;
        }
        const arrived: HeldCard[] = [];
        for (const id of moved) {
            const card = held.get(id);
            gone.delete(id);
            if (card === undefined) {
                gone.set(id, at);
            } else {
                arrived.push(card);
            }
        }
        shown = mergedByFiled(
            shown.filter((card) => !moved.has(card.id)),
            arrived.sort(byFiled),
        );
        // Oldest first, as they were written.
        for (const [id, left] of gone) {
            if (gone.size <= GONE_KEPT) {
                break;
            }
            gone.delete(id);
            goneSince = left;
        }
        rev = at;
    };

    // The revision a tag names, where this view gave it and still knows what moved since.
    const knownRev = (tag: string | undefined): number | undefined => {
        const at = tag?.startsWith(`${copy}.`) === true ? Number(tag.slice(copy.length + 1)) : Number.NaN;
        return Number.isInteger(at) && at >= goneSince && at <= rev ? at : undefined;
    };

    // One pass at a time. A read waits out the one under way and makes its own, which costs nothing where that one saw
    // everything: what it began too early to see is what this read is asked for.
    let passes = Promise.resolve();
    return {
        read: async (since) => {
            passes = passes.then(pass);
            await passes;
            const tag = `${copy}.${rev}`;
            const known = knownRev(since);
            return since === undefined || known === undefined
                ? { tag, cards: shown, gone: [] }
                : { tag, since, cards: shown.filter((card) => card.at > known), gone: [...gone].flatMap(([id, left]) => (left > known ? [id] : [])) };
        },
        size: () => held.size,
    };
};
