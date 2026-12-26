import { heardBy, type Reader } from "@intentic/sandbox-contract/schemas/agent-people";
import type { CardHears, CardNews } from "@intentic/sandbox-contract/schemas/agent-news";
import type { RosterCard } from "../../conversations/registry/projection/board-places.js";

// THE NEWS A CARD CARRIES TO ONE READER (sandbox-contract schemas/agent-news.ts): what the desk told of it
// (conversations/news/news-desk.ts), while it still stands, where it is theirs to hear and, for an ending, while they have not opened it.

/** Which of this card's news are this reader's to hear, by everybody's answers, which only the registry's card carries. */
export const hearsOf = (card: RosterCard, reader: Reader): CardHears => ({ asks: heardBy(card, reader, "asks"), finished: heardBy(card, reader, "finished") });

/** What `card` has to tell this reader, who last opened it at `seenAt`; undefined when that is nothing. */
export const newsOf = (card: RosterCard, reader: Reader, seenAt: number | undefined): CardNews | undefined => {
    const { told, board } = card;
    // A card nobody placed says no lane, so nothing on it could be shown to stand yet.
    if (told === undefined || board === undefined || card.archivedAt !== undefined) {
        return undefined;
    }
    if ((board.rides?.asks ?? board.lane) === "attention") {
        const { asks } = told;
        return asks !== undefined && heardBy(card.askedOn ?? card, reader, "asks") ? { id: `asks-${asks.at}`, kind: "asks", at: asks.at } : undefined;
    }
    const { finished } = told;
    // Another turn since is under way, or has an ending of its own.
    const stands = finished !== undefined && finished.quiet === undefined && board.lane === "finished" && finished.turn === card.answeredAt;
    return stands && finished.turn > (seenAt ?? 0) && heardBy(card, reader, "finished")
        ? { id: `finished-${finished.turn}`, kind: "finished", at: finished.at }
        : undefined;
};
