import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";

// WHAT THE SANDBOX HOLDS A DELEGATION TO (2026-12-19). Five numbers were sandbox settings, and none was one an owner has a
// reason to choose: a spawned child past the width already waits for memory (starting/child-room.ts) and for allowance
// (run/spend/budget-planner.ts), so the width binds mostly on unmetered providers and the runtime's own in-process
// subagents, and the other bounds only stop a runaway, which no owner wants any later than the sandbox does. Hitting one
// stops the agent rather than retrying.

/** How many subagents one conversation may run at the same time; a spawn past it waits for a sibling to end. */
const SUBAGENTS_AT_ONCE = 20;
/** How many subagents one conversation may start in all: twenty rounds of five reach the count of one round of a hundred. */
const SUBAGENTS_PER_TURN = 200;
/** How many levels deep delegation may go; 1 would let an agent delegate and its children not. The one whose runaway multiplies. */
const SUBAGENT_DEPTH = 3;
/**
 * How long a subagent refused for a spent allowance waits for the provider's reset before it goes again by itself, in
 * hours. Past it, it stops and its parent hears where else the work can go; one spawned with fallbacks waits at most 90
 * minutes and then moves to them (classify-failure.ts). Six, since the longest window a child sits behind is five hours.
 */
export const CHILD_RERUN_HORIZON_HOURS = 6;
/** How much of each allowance window, in points of 100, subagents leave for the owner's own conversations. */
export const SUBAGENT_RESERVE_PERCENT = 10;

/** The three bounds a suite narrows to reach a gate in a few spawns; the sandbox itself never does. */
export interface DelegationNarrowing {
    subagentsAtOnce?: number;
    subagentsPerTurn?: number;
    subagentDepth?: number;
}

// Held per fleet of actors (by its holdings door), so a narrowing never outlives the suite's own fleet.
type Fleet = Pick<ConversationActors, "holdings">;
const narrowing = new WeakMap<object, () => DelegationNarrowing>();

/** Tests only (harness/spawn-services.testing.ts): read this fleet's bounds from `read`, afresh each time. */
export const narrowDelegationForTest = (actors: Fleet, read: () => DelegationNarrowing): void => {
    narrowing.set(actors.holdings, read);
};

/** The bounds in force for a fleet: the constants above, which only a suite changes. */
export const delegationLimits = (actors: Fleet): { readonly atOnce: number; readonly perTurn: number; readonly depth: number } => {
    const narrowed = narrowing.get(actors.holdings)?.() ?? {};
    return {
        atOnce: narrowed.subagentsAtOnce ?? SUBAGENTS_AT_ONCE,
        perTurn: narrowed.subagentsPerTurn ?? SUBAGENTS_PER_TURN,
        depth: narrowed.subagentDepth ?? SUBAGENT_DEPTH,
    };
};
