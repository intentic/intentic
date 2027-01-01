import { computed, type ComputedRef, type Ref } from "vue";
import type { FleetLane } from "../../../../models/agent-status/agentStatus-lanes";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";

// What a query found on the lanes: which of a lane's cards lead it, how each card stands in the results, how many matches a
// lane holds, and the order they are read in.

// What a query's best hits are, read off the filter: a card it names by its id, then one that is titled with its words.
export interface HitRanks {
    readonly exact: (agent: FleetAgent) => boolean;
    readonly titled: (agent: FleetAgent) => boolean;
    // Direct hit on the card itself (not only a child riding under it), so parent sessions lead kin-only matches.
    readonly own?: (agent: FleetAgent) => boolean;
    // It says the query's words together, or says them all but apart from each other.
    readonly mentions: (agent: FleetAgent) => boolean;
    readonly apart: (agent: FleetAgent) => boolean;
}

// The best hits lead whatever list holds them: an exact id match on the card or a child first, then direct hits on the
// card itself (titled, other direct matches) ahead of kin cards kept only for a matching child, with apart-only matches
// last. Stable otherwise, so the lanes keep their order.
export const leadWith = (cards: FleetAgent[], ranks: HitRanks, childrenOf: (card: FleetAgent) => readonly FleetAgent[]): FleetAgent[] => {
    const direct = (card: FleetAgent): boolean => (ranks.own !== undefined ? ranks.own(card) : ranks.titled(card) || ranks.mentions(card) || ranks.apart(card));
    const rankOf = (card: FleetAgent): number => {
        const children = childrenOf(card);
        if (ranks.exact(card) || children.some(ranks.exact)) {
            return 0;
        }
        if (ranks.titled(card)) {
            return 1;
        }
        if (direct(card) && !ranks.apart(card)) {
            return 2;
        }
        if (children.some(ranks.titled)) {
            return 3;
        }
        if (children.some((child) => !ranks.apart(child))) {
            return 4;
        }
        return ranks.apart(card) ? 5 : 6;
    };
    return cards
        .map((card, at) => ({ card, at, rank: rankOf(card) }))
        .sort((a, b) => a.rank - b.rank || a.at - b.at)
        .map((entry) => entry.card);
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
    // One entry per card on the lane: hidden subagents never inflate match counts or Enter stepping. Selecting a `kin` card
    // opens its tray to show its matching children, and an exact child id still resolves via paneOrder (foundCard.ts).
    const hitsIn = (lane: FleetLane): readonly FleetAgent[] => host.cards(lane);
    return {
        foundAs: (card) => (host.filtering.value ? (ownHit(card) ? `hit` : `kin`) : undefined),
        keptIn: (lane) => hitsIn(lane).length + host.others(lane),
        hits: computed(() => (host.filtering.value ? host.order.flatMap(hitsIn) : [])),
    };
};
