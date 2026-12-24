import { placesOf } from "@intentic/sandbox-contract/models/board/places";
import type { BoardPlace } from "@intentic/sandbox-contract/schemas/agent-board";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";

// Where each card of the roster belongs (AgentSummary.board), put on it as it goes out. A card's place reads its own
// standing and that of what it rides under, so a parent that moved can move its children's: a listener holding the roster
// is sent those cards too, and nothing else is projected or weighed again for them.

const same = (a: BoardPlace, b: BoardPlace | undefined): boolean => a.lane === b?.lane && a.why === b.why && a.rides?.under === b.rides?.under && a.rides?.asks === b.rides?.asks;

/** A roster with each card's place on it: the live one, or the archive's. */
export const placedRoster = (cards: readonly AgentSummary[]): AgentSummary[] => {
    const places = placesOf(cards);
    return cards.map((card) => ({ ...card, board: places.get(card.id) }));
};

/**
 * `moved`, cards projected afresh, placed among the roster the listeners hold (`held`, each with the place it was last
 * sent), and every other card of it their moving placed elsewhere.
 */
export const placedAmong = (held: ReadonlyMap<string, AgentSummary>, moved: readonly AgentSummary[]): AgentSummary[] => {
    const fresh = new Set(moved.map((card) => card.id));
    const roster = [...moved, ...[...held.values()].filter((card) => !fresh.has(card.id))];
    const places = placesOf(roster);
    return roster.flatMap((card) => {
        const board = places.get(card.id);
        return board === undefined || same(board, card.board) ? [] : [{ ...card, board }];
    });
};
