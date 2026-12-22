import { z } from "zod";

// WHERE A CONVERSATION'S CARD BELONGS ON THE BOARD: the daemon's one reading of it (AgentSummary.board), worked out over
// the whole live roster (models/board/places.ts placesOf) each time the roster goes out. The board's rules used to run in
// every client: the web folded its trays by a copy of them, and the phone by a port in Rust that four rule changes had
// missed by 2026-12-21, so work an agent left undone read as Finished on a phone and as Attention in a browser. Both draw
// this now, and keep a rule of their own only for a daemon that sends none.
//
// Each card's own part of the reading and nothing of its family's: a reader shown fewer cards than the daemon holds (a
// guest, a fenced member, a board narrowed to one project) puts the family together from the riders it was sent, so a
// conversation it may not see never moves a card it does.
export type FleetLane = "attention" | "active" | "finished";
const FleetLaneSchema = z.enum(["attention", "active", "finished"]);

export interface BoardPlace {
    readonly lane: FleetLane;
    readonly rides?: BoardRide | undefined;
}
export interface BoardRide {
    readonly under: string;
    readonly asks: FleetLane;
}

const BoardPlaceMembers = z.object({
    lane: FleetLaneSchema.describe(
        "The lane its own standing files it in: `attention` waits on a person, `active` is working or goes on by itself, `finished` is over.",
    ),
    rides: z
        .object({
            under: z
                .string()
                .describe(
                    "The conversation it rides under: the one that started it, or the latest run of the same automation or extension job. That one may ride under another; the card is the one at the top that rides under none.",
                ),
            asks: FleetLaneSchema.describe(
                "The lane it asks that card to stand in, which goes in the most urgent one any of its riders ask for or its own: `attention` calls the reader through the card, `finished` asks nothing (over, or a stop its starter has already moved past).",
            ),
        })
        .optional()
        .describe("Set when it is drawn in another card's tray rather than as a card of its own. Under a conversation you are not shown, it is a card of its own in its `lane`."),
});
// Named, never inferred, as the card's `press` is (agent-press.ts): the types of every route that carries a card stay
// short enough for the declaration emitter.
export const BoardPlaceSchema: z.ZodType<BoardPlace> = BoardPlaceMembers;
