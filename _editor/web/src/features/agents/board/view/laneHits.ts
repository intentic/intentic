import { computed, type ComputedRef, type Ref } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";

// What a query found on the lanes: which of a lane's cards lead it, how each card stands in the results, how many matches a
// lane holds, and the order they are read in.

// What a query's best hits are, read off the filter: a card it names by its id, then one that is titled with its words.
export interface HitRanks {
    readonly exact: (agent: FleetAgent) => boolean;
    readonly titled: (agent: FleetAgent) => boolean;
    // It says the query's words together, or says them all but apart from each other.
    readonly mentions: (agent: FleetAgent) => boolean;
    readonly apart: (agent: FleetAgent) => boolean;
}

// The best hits lead whatever list holds them, each with the card it rides under: a pasted id is looking for that card, a
// title with the words is a conversation about them, and the ones that merely mention them follow (on the owner's own
// sandbox, 2026-12-24, half of what a one-word query found said the word once), the ones with the words only apart from
// each other last. Stable otherwise, so the lanes keep their order.
export const leadWith = (cards: FleetAgent[], ranks: HitRanks, childrenOf: (card: FleetAgent) => readonly FleetAgent[]): FleetAgent[] => {
    const holds = (card: FleetAgent, hit: (agent: FleetAgent) => boolean): boolean => hit(card) || childrenOf(card).some(hit);
    const rankOf = (card: FleetAgent): `exact` | `titled` | `rest` | `apart` => {
        if (holds(card, ranks.exact)) {
            return `exact`;
        }
        if (holds(card, ranks.titled)) {
            return `titled`;
        }
        return holds(card, ranks.apart) && !holds(card, ranks.mentions) ? `apart` : `rest`;
    };
    const { exact = [], titled = [], rest = [], apart = [] } = Object.groupBy(cards, rankOf);
    return [...exact, ...titled, ...rest, ...apart];
};

export interface LaneHitsHost {
    readonly filtering: Readonly<Ref<boolean>>;
    readonly order: readonly FleetLane[];
    // The query matched the agent itself, or the name its card goes by.
    readonly matches: (agent: FleetAgent) => boolean;
    readonly wears: (card: FleetAgent) => boolean;
    readonly childrenOf: (card: FleetAgent) => readonly FleetAgent[];
    // Every card a lane kept, drawn yet or not, and the rows it holds that are no card (its runs, its wakes).
    readonly cards: (lane: FleetLane) => readonly FleetAgent[];
    readonly others: (lane: FleetLane) => number;
}

export interface LaneHits {
    // How a card stands in the results: a match, or kept for one riding under it (AgentCard's `found`).
    readonly foundAs: (card: FleetAgent) => `hit` | `kin` | undefined;
    // How many matches a lane holds: rows the filter kept, not rows drawn, since the archive draws only a page of its own.
    readonly keptIn: (lane: FleetLane) => number;
    // Every match on the board in the order it is read, which Enter in the field walks (foundCard.ts).
    readonly hits: ComputedRef<readonly FleetAgent[]>;
}

export const useLaneHits = (host: LaneHitsHost): LaneHits => {
    const ownHit = (card: FleetAgent): boolean => host.matches(card) || host.wears(card);
    // What matched on a card: itself, and the children riding under it, each a row of its own; the card alone where only an
    // in-process subagent's title did, whose transcript is read in the card's chat.
    const hitsOn = (card: FleetAgent): readonly FleetAgent[] => {
        const hits = [...(ownHit(card) ? [card] : []), ...host.childrenOf(card).filter(host.matches)];
        return hits.length === 0 ? [card] : hits;
    };
    const hitsIn = (lane: FleetLane): readonly FleetAgent[] => host.cards(lane).flatMap(hitsOn);
    return {
        foundAs: (card) => (host.filtering.value ? (ownHit(card) ? `hit` : `kin`) : undefined),
        keptIn: (lane) => hitsIn(lane).length + host.others(lane),
        hits: computed(() => (host.filtering.value ? host.order.flatMap(hitsIn) : [])),
    };
};
