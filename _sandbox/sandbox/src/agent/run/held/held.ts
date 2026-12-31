import type { Logger } from "pino";
import type { ParkedRequest } from "@intentic/sandbox-contract/events/requests";
import type { ProcessIdentity } from "@intentic/base/proc-stat";
import type { FoldStanding } from "@intentic/sandbox-contract/transcript-fold";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import type { Holding } from "../../../conversations/actor/conversation-holdings.js";
import type { HeldRecord } from "../../../sessions/held-files.js";
import type { TurnTaint } from "../../../guard/turn-taint.js";
import type { RunLog, RunMark } from "../../../sessions/run-log.js";
import type { SteeringQueue } from "../../checkpoints/agent-steering.js";

// WHAT A TURN KNOWS OF AN AGENT THAT OUTLIVES THE DAEMON, whatever keeps it alive: a holder of the agent's own pipes
// (held-run.ts), or a server that was there before the turn. How far the turn's rows go is held-position.ts.

/** Held by the conversation while the run is, by the run's id. */
export const HELD_RUNS: Holding<Held> = { name: "held runs", dropped: (held) => void held.over() };

/** What holds a run's agent, if anything does. */
export const heldRunOf = (conversations: Pick<ConversationActors, "holdings">, run: { readonly id: string } | undefined): Held | undefined =>
    run === undefined ? undefined : conversations.holdings(HELD_RUNS).get(run.id);

/** What a takeover could not go on with once its turn had begun: the caller runs the turn again (held-attach.ts). */
export class TakeoverFailed extends Error {
    override readonly name = "TakeoverFailed";
}

/** What an earlier daemon left of a turn whose agent is still at work, or ended by itself since. */
export interface Takeover {
    // What the turn was opened with, less how its agent is held.
    readonly record: Pick<HeldRecord, "turnId" | "account" | "resumed" | "carriedCostUsd" | "tokens" | "refs" | "anchor" | "settling">;
    readonly mark: RunMark;
    // The cards that were up, which the agent asks about again.
    readonly parked: readonly ParkedRequest[];
    // When the turn's daemon was last heard of, epoch ms.
    readonly cutAt: number;
}

/** What a turn knows of itself as its agent starts, which its record keeps for the daemon after this one. */
export type HeldFacts = Pick<HeldRecord, "turnId" | "runtime" | "engine" | "account" | "resumed" | "tokens" | "refs" | "relay"> & { readonly anchor?: ProcessIdentity | undefined };

/** The run whose rows the position is about. */
export interface HeldBooks {
    readonly rows: () => number;
    readonly standing: () => FoldStanding;
    readonly log: RunLog;
}

export interface HeldDeps {
    readonly conversations: Pick<ConversationActors, "holdings">;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly conversationId: string;
    readonly run: string;
}

export interface Held {
    /** Set where this daemon goes on with an agent an earlier one started. */
    readonly takeover?: Takeover | undefined;
    /** The frame the turn is on is one the rows hold already. */
    readonly replaying: boolean;
    /** The turn is not this daemon's to write down: its spend was being written when it was cut, or it is given up and runs again. */
    readonly writtenElsewhere: boolean;
    readonly givenUp: boolean;
    /** The takeover did not hold, so the turn is to run again. */
    giveUp(): void;
    /** The run this is about, as it starts. */
    keptBy(books: HeldBooks): void;
    /** What is said into the turn from here on, before anything is. */
    hearSteers(steering: SteeringQueue): void;
    /** A row was drawn from outside the turn (a steer, a gate's card). */
    drawnBeside(): void;
    /** The bit that says the turn read something from outside, which the daemon after this one starts from. */
    tainting(taint: Pick<TurnTaint, "source">): void;
    /** Resolves once everything drawn so far is on disk, or that took too long: before the agent is answered on it. */
    written(): Promise<void>;
    /** The turn's spend and its books are about to be written: a daemon after this one finishes the turn without them. */
    settling(): Promise<void>;
    /** The run is recorded, or gone: its agent ended, and nothing of it left. Never throws. */
    over(): Promise<void>;
}
