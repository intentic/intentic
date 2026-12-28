import { supervising } from "@intentic/sandbox-contract/models/agent-standing";
import { awaitsWake, goesBySelf } from "@intentic/sandbox-contract/schemas/agent-next";
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import type { Services } from "../composition.js";

/* WHETHER THE RUN CARRYING AN ITEM OUT IS OVER, ASKED IN ONE PLACE. A run is a conversation, and one with no turn under
   way is not over while something is to bring it back: called dead then, its item offers a retry and a discard, and the
   retry carries it out a second time beside the run that goes on. Each of these was a run called dead, or would have been:
   - 2026-12-25: two actions turned away for memory, kept and sent again once there was room.
   - 2026-12-28: a release waiting hours for a build on GitHub, a watch armed. It was failed twice, and the owner, shown a
     run that had stopped, discarded the card while the run went on without it.
   - The same run then waited for the owner's yes on a card of its own, which its turn does not outlive: only the needs
     store knows of that one. */

type Readers = Pick<Services, "agents" | "conversations" | "needs" | "watchJournal">;

// What the daemon holds of it now: a turn under way or held to be sent, else the card's own readings of what carries it
// on (a wake, a runner's watch, a booked message, a subagent or a workflow run that reports to it).
const heldHere = ({ agents, conversations }: Readers, conversationId: string): boolean => {
    const state = conversations.state(conversationId);
    if (state !== undefined && (state.phase.kind !== `idle` || state.resume.held?.fired === false)) {
        return true;
    }
    const card = agents.get(conversationId);
    return card !== undefined && (awaitsWake(card) || goesBySelf(card) || supervising(card) || (card.watches?.length ?? 0) > 0);
};

/**
 * The conversations carrying out one of `items` that are not over. The watch journal and the needs store are asked beside
 * what is held in memory, since the queue is read at boot before every watch is armed and every card is shown again.
 */
export const runsGoingOn = async (services: Readers, items: readonly ApprovalSummary[]): Promise<ReadonlySet<string>> => {
    const runs = [...new Set(items.flatMap(({ conversationId }) => (conversationId === undefined ? [] : [conversationId])))];
    if (runs.length === 0) {
        return new Set();
    }
    const watched = new Set((await services.watchJournal.list()).map(({ conversationId }) => conversationId));
    const goingOn = await Promise.all(
        runs.map(async (run) => heldHere(services, run) || watched.has(run) || (await services.needs.list({ conversationId: run, open: true })).length > 0),
    );
    return new Set(runs.filter((_, index) => goingOn[index]));
};

/** What an item says once its run is taken for dead, and what tells the sandbox's own verdict from a run's report of a failure. */
export const RUN_LOST = `The run that was carrying this out stopped before it said what happened. Check before retrying, it may already be done.`;

/** Whether the sandbox gave this item's run up for dead, which a run that turns out to go on takes back. */
export const givenUp = (item: ApprovalSummary): boolean => item.status === `failed` && item.error === RUN_LOST;

/** Whether an item is being carried out at this moment, whatever its row says of a run given up too early. */
export const beingCarriedOut = async (services: Readers, item: ApprovalSummary): Promise<boolean> =>
    (item.status === `running` || givenUp(item)) && (await runsGoingOn(services, [item])).size > 0;
