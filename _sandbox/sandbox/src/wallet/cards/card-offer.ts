import type { CardOffer } from "@intentic/sandbox-contract/events/requests";
import type { GuardrailDecision } from "@intentic/sandbox-contract/schemas/guardrails";
import type { QueuedCall as ShownCall } from "@intentic/sandbox-contract/schemas/needs";
import { type AskDeps, askPerson, cliRefusalOf } from "../../guard/ask-person.js";
import { callWords } from "../../guard/ask-words.js";
import { type DrawnCard, whyOf } from "../../guard/card-offers.js";
import type { CliAnswer } from "../../http/cli-answer.js";
import { opt } from "../../opt.js";
import type { OpenedPurchase } from "./card-store.js";

/* THE OWNER'S YES TO ONE CARD PURCHASE (2026-12-21). Every card purchase is the owner's to approve, whatever the
 * guardrails let through unasked elsewhere: `payments` at `never` refuses it, at `queue` it waits on a need, otherwise a
 * card goes up in the conversation (`card_offer`) naming the merchant's host, the amount and currency, the rail and the
 * agent's why. Only the bound owner's click answers it, and their editor makes the approval on the platform first
 * (protocol/wallet/wallet-approval.ts subject `card`), whose id rides the yes: the platform makes no card without it. It
 * outlives the CLI call as a payment's does (guard/ask-person.ts). */

// What a purchase asks for, as the gate read it.
export interface AskedPurchase extends OpenedPurchase {
    readonly conversationId: string;
    readonly limitMinor: number;
}

// What lets the card be made: the owner's click or their yes on the queued need, each with the platform approval's id
// where their editor made one.
export type CardApproved =
    | { readonly by: "card"; readonly card: DrawnCard; readonly approvalId?: string | undefined }
    | { readonly by: "need"; readonly approvalId?: string | undefined };

export const isCardApproved = (answer: CardApproved | CliAnswer): answer is CardApproved => "by" in answer;

// The purchase as a queued need shows it and as its words are built (guard/ask-words.ts).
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

/** The owner's answer to one purchase: what lets the card be made, or what the call answers instead. `refused` records one their guardrails refuse. */
export const ownersCardApproval = async (
    deps: AskDeps,
    purchase: AskedPurchase,
    decision: GuardrailDecision,
    refused: () => Promise<CliAnswer>,
    signal: AbortSignal,
): Promise<CardApproved | CliAnswer> => {
    const asked = await askPerson(deps, {
        gate: "card",
        conversationId: purchase.conversationId,
        key: keyOf(purchase),
        words: callWords(cardCall(purchase)),
        // Only the owner answers a purchase: no standing yes reaches it, and no guardrail lets one through unasked.
        standing: "none",
        wait: { signal },
        rule: () => (decision.rule === "allow" ? { ...decision, rule: "ask" } : decision),
        judge: () => ({
            card: { kind: "card_offer", offer: offerOf(purchase) },
            // A purchase is money: told to the owner's devices even while they are in the editor.
            insist: true,
            need: () => ({
                title: `A card for ${purchase.amount} ${purchase.currency.toUpperCase()} at ${purchase.merchantHost}?`,
                why: purchase.why,
                call: cardCall(purchase),
                useCase: "payments",
            }),
            decided: async (how) => {
                if (how === "never") {
                    await refused();
                }
            },
        }),
    });
    if (!asked.yes) {
        return cliRefusalOf(asked);
    }
    const approvalId = opt("approvalId", asked.approvalId);
    return asked.card === undefined ? { by: "need", ...approvalId } : { by: "card", card: asked.card, ...approvalId };
};
