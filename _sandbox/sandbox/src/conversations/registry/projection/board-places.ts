import { cardIn, placesOf } from "@intentic/sandbox-contract/models/board/places";
import type { BoardPlace } from "@intentic/sandbox-contract/schemas/agent-board";
import type { AudienceFacts } from "@intentic/sandbox-contract/schemas/agent-people";
import type { MarkedSummary } from "../../../auth/scope/read-markers.js";
import type { NewsMarks } from "../../news/news-marks.js";

// Where each card of the roster belongs (AgentSummary.board), put on it as it goes out. A card's place reads its own
// standing and that of what it rides under, so a parent that moved can move its children's: a listener holding the roster
// is sent those cards too, and nothing else is projected or weighed again for them.

/**
 * A card as the registry builds it, before anybody is shown it: the wire's summary, every reader's marker beside the
 * owner's, what of its news was told, and whose people an ask of it waits on. The last three become each reader's own as
 * the card is framed for them (auth/fleet-scope.ts framedSummary), and are never sent as they stand.
 */
export type RosterCard = MarkedSummary & {
    readonly told?: NewsMarks | undefined;
    // The people of the card it is drawn on, where it asks something through one that is not its own.
    readonly askedOn?: AudienceFacts | undefined;
};

/** What a roster says of one card's place. */
export type CardPlacing = Pick<RosterCard, "board" | "askedOn">;

/** Whether two readings of one card's place say the same. */
export const samePlace = (a: BoardPlace, b: BoardPlace | undefined): boolean => a.lane === b?.lane && a.why === b.why && a.rides?.under === b.rides?.under && a.rides?.asks === b.rides?.asks;

const peopleOf = ({ owner, startedBy, participants, notify, tellWhenDone }: AudienceFacts): AudienceFacts => ({ owner, startedBy, participants, notify, tellWhenDone });

// Each card's place among `cards`, with the people an ask riding another card waits on.
const placing = (cards: readonly RosterCard[]): ((card: RosterCard) => CardPlacing) => {
    const places = placesOf(cards);
    const byId = new Map(cards.map((card) => [card.id, card] as const));
    return ({ id }) => {
        const board = places.get(id);
        const on = board?.rides?.asks === "attention" ? byId.get(cardIn(places, id)) : undefined;
        return { board, askedOn: on === undefined ? undefined : peopleOf(on) };
    };
};

/** The live roster with each card's place on it; the archive is placed a family at a time (conversations/archive-view.ts). */
export const placedRoster = (cards: readonly RosterCard[]): RosterCard[] => {
    const placeOf = placing(cards);
    return cards.map((card) => ({ ...card, ...placeOf(card) }));
};

/**
 * `moved`, cards projected afresh, placed among the roster the listeners hold (`held`, each with the place it was last
 * sent), and every other card of it their moving placed elsewhere.
 */
export const placedAmong = (held: ReadonlyMap<string, RosterCard>, moved: readonly RosterCard[]): RosterCard[] => {
    const fresh = new Set(moved.map((card) => card.id));
    const roster = [...moved, ...[...held.values()].filter((card) => !fresh.has(card.id))];
    const placeOf = placing(roster);
    return roster.flatMap((card) => {
        const placed = placeOf(card);
        return placed.board === undefined || samePlace(placed.board, card.board) ? [] : [{ ...card, ...placed }];
    });
};
