import type { TurnEnding } from "@intentic/sandbox-contract/events/transcript";
import { chatStateOf } from "@intentic/sandbox-contract/models/board/chat-situation";
import { failureCourseOf } from "@intentic/sandbox-contract/policy/failure-codes";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { HandoffOffer } from "@intentic/sandbox-contract/schemas/providers/handoff";
import type { ChatOffer } from "@intentic/sandbox-contract/schemas/chat-state";

/* WHAT A DEMO CARD'S CHAT SHOWS (AgentSummary.chat), by the contract's one rule over what the fixture says of the card, as
   the daemon states it over what its conversation holds (turn-ending.ts chatOf). Read each time a card goes out, so a
   press that moves a card moves its chat with it. */

const started = new Map<string, number>();

/** The id of the turn on a conversation, or of its last (turn.ts createRun). */
export const runIdOf = (conversationId: string): string => {
    const turns = started.get(conversationId);
    return turns === undefined ? `run_${conversationId}` : `run_${conversationId}_${turns}`;
};

/** The turn starting now goes by an id of its own, as the daemon's do: a chat tells one turn's rows from another's by it. */
export const startsRun = (conversationId: string): void => {
    started.set(conversationId, (started.get(conversationId) ?? 0) + 1);
};

const rerunOf = ({ next }: AgentSummary): Pick<TurnEnding, "scheduled" | "nextAt"> => {
    if (next?.kind !== `rerun`) {
        return {};
    }
    return next.at > Date.now() ? { scheduled: true, nextAt: Math.ceil(next.at / 1000) } : { scheduled: true };
};

// A held turn whose session is large enough that how it goes on is worth asking (handoff.ts): the card's Hand-off question.
const HANDOFFS: Readonly<Record<string, HandoffOffer>> = {
    cnv_busy_icon: { suggested: `carry`, basis: `size`, carry: { tokens: 118_000 }, summary: { tokens: 9_000, reads: 60_000 } },
};

const failureEnding = (card: AgentSummary): TurnEnding | undefined => {
    if (card.failureCode === `rate_limit`) {
        const ending: TurnEnding = { reason: `limit`, ...rerunOf(card) };
        if (card.limitResetsAt !== undefined) {
            ending.resetsAt = card.limitResetsAt;
        }
        if (card.limitHeld === true) {
            ending.held = HANDOFFS[card.id] === undefined ? { ran: true } : { ran: true, handoff: HANDOFFS[card.id] };
        }
        return ending;
    }
    if (card.failureCode === `provider-outage`) {
        return { reason: `outage`, ...rerunOf(card) };
    }
    if (card.failureCode === `safeguard-flagged`) {
        return { reason: `flagged` };
    }
    return failureCourseOf(card.failureCode) === `carry` && card.failureRepeats === undefined ? { reason: `stopped`, ...rerunOf(card) } : undefined;
};

const endingOf = (card: AgentSummary): TurnEnding | undefined => {
    if (card.press !== undefined) {
        return card.press.kind === `continue` ? card.press.ending : undefined;
    }
    if (card.status === `stopped` || card.status === `interrupted`) {
        return { reason: `stopped` };
    }
    return card.status === `error` ? failureEnding(card) : undefined;
};

// Words a refusal holds are what a press sends (`queueResume`), so the turn itself is not offered beside them.
const continueOf = ({ id, queue }: AgentSummary): Omit<ChatOffer, "kind"> | undefined =>
    queue?.paused === `refused` && queue.items.length > 0 ? undefined : { id: runIdOf(id) };

/** The card with what its chat shows and which presses work. */
export const withChat = (card: AgentSummary): AgentSummary => ({
    ...card,
    chat: chatStateOf({
        // A land runs beside a turn that has finished.
        status: card.status === `landing` ? `idle` : card.status,
        next: card.next,
        ending: endingOf(card),
        run: runIdOf(card.id),
        asks: `ask_${card.id}`,
        continues: continueOf(card),
    }),
});
