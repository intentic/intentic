import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";

// Every fork taken from a conversation, by the cut it was taken at, built once per roster: each turn of an open chat
// asks for its own cut's forks (ChatForkCut), and filtering the whole fleet per turn on every roster frame made a long
// chat's buttons cost the fleet's size times the chat's. A roster is replaced whole on each frame, never mutated, so its
// identity is what the index is kept by.
const indexes = new WeakMap<readonly FleetAgent[], ReadonlyMap<string, readonly FleetAgent[]>>();

// The same empty answer every time, so a turn nobody forked from keeps the value it had and redraws nothing.
const NONE: readonly FleetAgent[] = [];

const keyOf = (conversationId: string, cut: number): string => `${conversationId}\0${cut}`;

export const forksAt = (fleet: readonly FleetAgent[], conversationId: string, cut: number): readonly FleetAgent[] => {
    let index = indexes.get(fleet);
    if (index === undefined) {
        index = Map.groupBy(
            fleet.filter((agent) => agent.forkedFrom !== undefined),
            ({ forkedFrom }) => keyOf(forkedFrom!.conversationId, forkedFrom!.index),
        );
        indexes.set(fleet, index);
    }
    return index.get(keyOf(conversationId, cut)) ?? NONE;
};
