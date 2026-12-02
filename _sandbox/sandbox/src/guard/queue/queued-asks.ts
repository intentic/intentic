import { opt } from "../../opt.js";
import { type CardToHold, createHeldAsks } from "../held-asks.js";

/* A CALL QUEUED FOR THE OWNER (docs/architecture/guardrails.md, the `queue` answer). Where the owner's guardrails answer
   `queue`, the gate raises its card as it would to ask, but the call does not wait on it: it answers at once that the
   call is queued for the owner, nothing ran, and the agent should carry on with other work rather than try another way.
   The card is the gate's own, held exactly as guard/held-asks.ts holds a card a call stopped waiting on: no clock ends
   it, the turn's close holds for it, and the owner's yes is kept for that exact call and wakes the conversation to make
   it again (guard/held-cards.ts). The one difference from asking is the wait: none.

   A queued card is a card all the same, so whatever answers a card without a person still answers it ("Allow everything
   in this conversation", the auto-approve mark): QUEUE_GRACE_MS gives that answer, read from its file, the moment it
   needs to be the call's own. Raise the card with `queued: true` (guard/card-offers.ts `Card`) so the card log names it
   queued rather than asked; a gate that writes the safety log records `queued` as its outcome. */

// How long a queued call waits for its card before answering: long enough for an answer the sandbox gives by itself (a
// standing yes, read from the conversation's grants file) to be this call's, never long enough to wait for a person. A
// standing yes that lands later is not lost: the close carries it and wakes the conversation, as for any card.
const QUEUE_GRACE_MS = 1_000;

export interface QueueCall<Answer> {
    readonly conversationId: string;
    // The exact call within its conversation: the same key again finds the same card, or the yes kept for it.
    readonly key: string;
    // What the call answers while the card is up: queued for the owner, nothing ran (queuedWords below).
    readonly queued: () => Answer;
    // The caller's own lifetime: its abort ends the grace, never the card.
    readonly signal?: AbortSignal;
}

export interface QueuedAsks<Answer> {
    // The same call's card, still up or answered and not yet collected: its answer if there is one, else `queued` again,
    // at once. Undefined where there is no such card, so the gate decides afresh.
    readonly reattach: (call: QueueCall<Answer>) => Promise<Answer> | undefined;
    // Raises the gate's card, holds it for the turn's close, and answers at once: `queued`, or the card's own answer
    // where the sandbox gave one by itself within the grace.
    readonly queue: (call: QueueCall<Answer>, card: CardToHold<Answer>) => Promise<Answer>;
}

/** One gate's queued calls, one registry per gate as with createHeldAsks, so two gates never share a card. */
export const createQueuedAsks = <Answer>(graceMs: number = QUEUE_GRACE_MS): QueuedAsks<Answer> => {
    const asks = createHeldAsks<Answer>();
    const asked = (call: QueueCall<Answer>) => ({
        conversationId: call.conversationId,
        key: call.key,
        waiting: call.queued,
        budgetMs: graceMs,
        arrivedAt: Date.now(),
        ...opt("signal", call.signal),
    });
    return {
        reattach: (call) => asks.reattach(asked(call)),
        queue: (call, card) => asks.reattach(asked(call)) ?? asks.ask(asked(call), card),
    };
};

export interface QueuedWords {
    // Why it is queued rather than run, as a clause: `this turn took in outside content (a fetched web page)`.
    readonly because: string;
    // What waits, as "<waiting> waits for their yes" reads it: `deleting this on "rog"`.
    readonly waiting: string;
    // What did not happen: "Nothing has run".
    readonly notYet: string;
    // What a different try would look like, as "do not <another>" reads it: `run a different command to do the same thing`.
    readonly another: string;
}

/** What a queued call tells the agent, in one shape for every gate. Pure. */
export const queuedWords = (words: QueuedWords): string =>
    `Queued for the owner: ${words.because}, so ${words.waiting} waits for their yes. ${words.notYet}. ` +
    `A card waits for them with no time limit; if they allow it, you are told to make this exact call again, and it goes through then. ` +
    `Do not retry it now, and do not ${words.another}. Nothing is broken and nothing refused it, so do not report it as refused or blocked: ` +
    `carry on with the rest of your work, and say in your summary what waits for the owner.`;
