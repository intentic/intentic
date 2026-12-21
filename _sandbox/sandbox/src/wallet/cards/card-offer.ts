import type { CardOffer } from "@intentic/sandbox-contract/events/requests";
import type { GuardrailDecision } from "@intentic/sandbox-contract/schemas/guardrails";
import type { QueuedCall as ShownCall } from "@intentic/sandbox-contract/schemas/needs";
import { type CardDeps, cardRun, type LiveCard, raiseRequest, type SettledCard, whyOf } from "../../guard/card-offers.js";
import { createHeldAsks, type HeldAnswer, type HoldDeps } from "../../guard/held-asks.js";
import { wakeWords } from "../../guard/held-cards.js";
import { createQueuedAsks, type QueuedCall } from "../../guard/queue/queued-asks.js";
import { callWords } from "../../guard/queue/queued-words.js";
import { type CliAnswer, refusalAnswer } from "../../http/cli-answer.js";
import { opt } from "../../opt.js";
import type { OpenedPurchase } from "./card-store.js";

/* THE OWNER'S YES TO ONE CARD PURCHASE (2026-12-21). Every card purchase is the owner's to approve, whatever the
 * guardrails let through unasked elsewhere: `payments` at `never` refuses it, at `queue` it waits on a need, otherwise a
 * card goes up in the conversation (`card_offer`) naming the merchant's host, the amount and currency, the rail and the
 * agent's why. Only the bound owner's click answers it, and their editor makes the approval on the platform first
 * (protocol/wallet/wallet-approval.ts subject `card`), whose id rides the yes: the platform makes no card without it. The card
 * outlives the CLI call as a payment's does (guard/held-asks.ts): the same `wallet card` again collects the answer, and a
 * yes given after the turn ended wakes the conversation to run it again. */

// What a purchase asks for, as the gate read it.
export interface AskedPurchase extends OpenedPurchase {
    readonly conversationId: string;
    readonly limitMinor: number;
}

// What lets the card be made: the owner's click or their yes on the queued need, each with the platform approval's id
// where their editor made one.
export type CardApproved =
    | { readonly by: "card"; readonly card: SettledCard<"card_offer">; readonly approvalId?: string | undefined }
    | { readonly by: "need"; readonly approvalId?: string | undefined };

export const isCardApproved = (answer: CardApproved | CliAnswer): answer is CardApproved => "by" in answer;

export interface CardAskDeps extends CardDeps {
    readonly hold: HoldDeps;
    // The bound owner; undefined on a daemon nobody signs in to, where its one person answers.
    readonly ownerEmail?: () => Promise<string | undefined>;
    // A purchase the owner skipped or nobody answered, for the record and the trail.
    readonly settledWithout: (purchase: AskedPurchase, status: "declined" | "unanswered", approval: "card" | "need") => Promise<void>;
}

// The open card purchases, by the exact purchase, so a yes given after the CLI stopped waiting makes that card once.
const offers = createHeldAsks<SettledCard<"card_offer"> | "waiting">();

// The purchase as a queued need shows it and as its words are built (guard/queue/queued-words.ts).
const cardCall = (purchase: AskedPurchase): ShownCall => ({
    gate: "card",
    rail: purchase.rail,
    merchantUrl: purchase.merchantUrl,
    merchantHost: purchase.merchantHost,
    amount: purchase.amount,
    amountMinor: purchase.amountMinor,
    currency: purchase.currency,
    limit: purchase.limit,
});

// One spelling per purchase: what the owner's approval binds to (rail, host, amount, currency), so a different page on
// the same shop for the same amount is the same purchase, and any other amount is another.
const keyOf = (purchase: AskedPurchase): string => JSON.stringify(["card", purchase.rail, purchase.merchantHost, purchase.amountMinor, purchase.currency]);

const offerOf = (purchase: AskedPurchase): CardOffer => ({
    merchantUrl: purchase.merchantUrl,
    merchantHost: purchase.merchantHost,
    rail: purchase.rail,
    amount: purchase.amount,
    amountMinor: purchase.amountMinor,
    currency: purchase.currency,
    limit: purchase.limit,
    ...whyOf(purchase.why),
});

const raiseOffer = async (deps: CardAskDeps, run: LiveCard, purchase: AskedPurchase, ended: AbortSignal): Promise<HeldAnswer<SettledCard<"card_offer">>> => {
    const owner = await deps.ownerEmail?.();
    const card = await raiseRequest(deps, run, {
        kind: "card_offer",
        onAbort: { kind: "card_offer", requestId: "", approve: false },
        raised: (requestId) => ({ kind: "card_offer", requestId, offer: offerOf(purchase) }),
        mayAnswer: (caller) =>
            owner === undefined || caller?.email.toLowerCase() === owner.toLowerCase() ? undefined : `Only the owner (${owner}) can approve a card purchase from this sandbox.`,
        approves: (reply) => reply.approve,
        // A purchase is money: told to the owner's devices even while they are in the editor.
        insist: true,
        signal: ended,
    });
    if (card.decision !== "approved") {
        await deps.settledWithout(purchase, card.decision, "card");
    }
    return { answer: card, outcome: { decision: card.decision } };
};

// What stands for the same purchase on the needs, else a new need where the guardrails queue it.
const queuedPurchase = async (deps: CardAskDeps, purchase: AskedPurchase, decision: GuardrailDecision, because: string): Promise<CardApproved | CliAnswer | undefined> => {
    const queued = decision.rule === "queue";
    if (deps.hold.queue === undefined) {
        return queued ? refusalAnswer(409, "no_queue", "This purchase waits for the owner, and there is nowhere to queue it for them. No card was made.") : undefined;
    }
    const queue = createQueuedAsks(deps.hold.queue);
    const call: QueuedCall<CardApproved | CliAnswer> = {
        conversationId: purchase.conversationId,
        gate: "card",
        key: keyOf(purchase),
        // Only the owner answers a purchase: no standing yes reaches it.
        standing: "none",
        refuse: (text, why) => (why === "queued" ? refusalAnswer(409, "queued_for_owner", text) : refusalAnswer(403, "declined", text)),
        go: (yes) => ({ by: "need", ...opt("approvalId", yes.by === "owner" ? yes.approvalId : undefined) }),
    };
    const stands = await queue.reattach(call);
    if (stands !== undefined || !queued) {
        return stands?.answer;
    }
    return queue.queue(call, () => ({
        title: `A card for ${purchase.amount} ${purchase.currency.toUpperCase()} at ${purchase.merchantHost}?`,
        why: purchase.why,
        subject: { call: cardCall(purchase), useCase: "payments", source: decision.source, because },
    }));
};

/** The owner's answer to one purchase: what lets the card be made, or what the call answers instead. */
export const ownersCardApproval = async (deps: CardAskDeps, purchase: AskedPurchase, decision: GuardrailDecision, because: string, signal: AbortSignal): Promise<CardApproved | CliAnswer> => {
    const run = cardRun(deps, purchase.conversationId);
    if (run === undefined) {
        return refusalAnswer(409, "no_conversation", "A card purchase needs a live conversation to ask the owner in, and none could be found. No card was made.");
    }
    const key = keyOf(purchase);
    const asked = { conversationId: run.conversationId, key, waiting: () => "waiting" as const, signal };
    const carded = offers.reattach(asked);
    const queued = carded === undefined ? await queuedPurchase(deps, purchase, decision, because) : undefined;
    if (queued !== undefined) {
        return queued;
    }
    const answered = await (carded ??
        offers.ask(asked, {
            raise: (ended: AbortSignal) => raiseOffer(deps, run, purchase, ended),
            told: wakeWords(callWords(cardCall(purchase))),
            held: deps.hold.held,
            finished: deps.hold.finished(run.conversationId),
        }));
    if (answered === "waiting") {
        return refusalAnswer(
            409,
            "awaiting_owner",
            "Still waiting for the owner: a card asks them to approve this purchase, and no card exists yet. Exactly the same `wallet card` command again collects their answer; if they approve it after this turn ends, you are woken to run it again.",
        );
    }
    if (answered.decision === "unanswered") {
        return refusalAnswer(408, "unanswered", "The turn ended before the owner answered: no card was made.");
    }
    if (answered.decision === "declined") {
        return refusalAnswer(403, "declined", "The owner declined this purchase: no card was made.");
    }
    return { by: "card", card: answered, ...opt("approvalId", answered.reply.approvalId) };
};
