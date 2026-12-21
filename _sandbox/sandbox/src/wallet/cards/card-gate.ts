import { errorMessage } from "@intentic/base/errors";
import { hostCovers, normalizeHostPattern } from "@intentic/sandbox-contract/policy/secret-hosts";
import {
    type CardRail,
    CardRailSchema,
    cardLimitMinor,
    CurrencySchema,
    decimalToMinor,
    merchantHostOf,
    minorToDecimal,
} from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import type { WalletConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { atomicToUsd, usdToAtomic } from "@intentic/sandbox-contract/x402";
import type { WalletCardRails } from "@intentic/api-contract/ingress";
import { cardRun } from "../../guard/card-offers.js";
import type { GuardrailsService } from "../../guardrails/guardrails-service.js";
import { guardrailSourceWords } from "../../guardrails/guardrail-gates.js";
import { type CliAnswer, refusalAnswer } from "../../http/cli-answer.js";
import { type PaymentRow, spentTodayAtomic } from "../wallet-ledger.js";
import { toldCard, issueApproved, type IssueDeps } from "./card-issue.js";
import { type AskedPurchase, type CardAskDeps, isCardApproved, ownersCardApproval } from "./card-offer.js";
import { type CardPurchaseRow, usdCardCentsToday } from "./card-store.js";

/* `wallet card` (2026-12-21): one card for one purchase at an ordinary merchant, the owner approving each. In order:
 *   1. the wallet capability is connected (a card purchase is the wallet's spend, and a conversation's reach names it);
 *   2. the merchant is an https host, the amount reads in the currency's own minor unit, the rail is one the platform
 *      offers and has set up for the owner (Issuing: a cardholder on file, the purchase in the cards' currency; Link: the
 *      owner's Link wallet connected);
 *   3. the conversation's reach includes the wallet; the wallet's deny list does not cover the merchant;
 *   4. a purchase in US dollars counts against the wallet's daily cap and the guardrails' per-conversation cap, together
 *      with today's x402 payments (a purchase in another currency is not counted: no rate is assumed here);
 *   5. the guardrail `payments`: `never` refuses, `queue` waits on a need, anything else asks on a card. Nothing pays a
 *      card unasked, whatever the cap for x402 payments says;
 *   6. the platform makes the card against the owner's approval and this sandbox holds its details (card-issue.ts).
 * Every refusal says no card was made. */

export interface CardRequest {
    readonly merchantUrl: string;
    readonly amount: string;
    readonly currency: string;
    readonly rail?: string | undefined;
    readonly why?: string | undefined;
    // The conversation its turn proved; undefined where none did (the sole live run is asked in, if there is one).
    readonly conversationId: string | undefined;
    readonly signal: AbortSignal;
}

export interface CardGateDeps extends CardAskDeps, IssueDeps {
    readonly wallet: () => Promise<WalletConfig | undefined>;
    readonly guardrails: Pick<GuardrailsService, "rule" | "read">;
    // Today's x402 payments, which the dollar caps count with card purchases.
    readonly payments: () => Promise<readonly PaymentRow[]>;
    // Why this conversation may not spend the wallet, where its reach withholds it.
    readonly withheld?: (conversationId: string | undefined) => Promise<string | undefined>;
}

// An entry list as the owner typed it, each read as a host pattern (payment-offer.ts reads the same list the same way).
const patternsOf = (list: string | readonly string[] | undefined): readonly string[] =>
    [list ?? []]
        .flat()
        .flatMap((typed) => typed.split(/[\n,]/))
        .flatMap((entry) => (entry.trim() === "" ? [] : (normalizeHostPattern(entry.trim()) ?? [])));

const NOTHING = "No card was made.";

// The rail asked for, or the one that can take this purchase: Issuing where it is ready and in this currency, else Link.
const defaultRail = (rails: WalletCardRails, currency: string): CardRail => {
    const issuingTakes = rails.issuing.available && rails.issuing.ready && (rails.issuing.currency === undefined || rails.issuing.currency === currency);
    if (issuingTakes) {
        return "issuing";
    }
    return (rails.link.available && rails.link.ready) || !rails.issuing.available ? "link" : "issuing";
};

const railFor = (asked: CardRail | undefined, rails: WalletCardRails, currency: string): { readonly rail: CardRail } | { readonly refusal: CliAnswer } => {
    const rail = asked ?? defaultRail(rails, currency);
    const offered = rail === "issuing" ? rails.issuing : rails.link;
    if (!offered.available) {
        return { refusal: refusalAnswer(404, "rail_unavailable", `This platform does not offer ${rail === "issuing" ? "Issuing cards" : "Link"} for card purchases. ${NOTHING}`) };
    }
    if (!offered.ready) {
        return {
            refusal: refusalAnswer(
                409,
                "rail_not_ready",
                rail === "issuing"
                    ? `The owner has not set up a cardholder for Issuing cards yet: they do it on the platform's Wallet page. ${NOTHING}`
                    : `The owner has not connected their Link wallet yet: they do it on the platform's Wallet page. ${NOTHING}`,
            ),
        };
    }
    if (rail === "issuing" && rails.issuing.currency !== undefined && rails.issuing.currency !== currency) {
        return {
            refusal: refusalAnswer(
                409,
                "wrong_currency",
                `Issuing cards on this platform are in ${rails.issuing.currency.toUpperCase()}, and this purchase is in ${currency.toUpperCase()}: name the price in ${rails.issuing.currency.toUpperCase()} as the merchant charges it${rails.link.available ? ", or use --rail link" : ""}. ${NOTHING}`,
            ),
        };
    }
    return { rail };
};

// The dollar caps on a purchase in US dollars, with today's x402 payments; undefined where it fits.
const overCaps = async (deps: CardGateDeps, config: WalletConfig, purchase: AskedPurchase, cards: readonly CardPurchaseRow[], now: number): Promise<string | undefined> => {
    if (purchase.currency !== "usd") {
        return undefined;
    }
    const centsToAtomic = (cents: number): bigint => BigInt(cents) * 10_000n;
    const payments = await deps.payments();
    const amount = centsToAtomic(purchase.amountMinor);
    const spent = spentTodayAtomic(payments, now, usdToAtomic) + centsToAtomic(usdCardCentsToday(cards, now));
    if (spent + amount > usdToAtomic(config.dailyCapUsd)) {
        return `This purchase is $${purchase.amount}, and $${atomicToUsd(spent)} of the wallet's $${config.dailyCapUsd} daily cap is already spent or in flight. ${NOTHING} The cap resets at midnight UTC; the owner can raise it on the wallet's card.`;
    }
    const conversationCap = (await deps.guardrails.read()).guardrails.paymentConversationCapUsd;
    if (conversationCap !== undefined) {
        const spentHere = spentTodayAtomic(payments, now, usdToAtomic, purchase.conversationId) + centsToAtomic(usdCardCentsToday(cards, now, purchase.conversationId));
        if (spentHere + amount > usdToAtomic(conversationCap)) {
            return `This purchase is $${purchase.amount}, and this conversation has already spent or has in flight $${atomicToUsd(spentHere)} of the $${conversationCap} one conversation may spend in a day. ${NOTHING} The cap resets at midnight UTC; only the owner can change it, on Sandbox ▸ Guardrails.`;
        }
    }
    return undefined;
};

// The request read and checked against itself and the platform's rails: the purchase, or the refusal.
const purchaseOf = async (deps: CardGateDeps, request: CardRequest, conversationId: string): Promise<AskedPurchase | CliAnswer> => {
    const merchant = merchantHostOf(request.merchantUrl);
    if ("refusal" in merchant) {
        return refusalAnswer(400, "invalid_merchant", `--merchant: ${merchant.refusal}. ${NOTHING}`);
    }
    const currency = CurrencySchema.safeParse(request.currency);
    if (!currency.success) {
        return refusalAnswer(400, "invalid_currency", `--currency wants an ISO 4217 code like usd or eur, got: ${request.currency.slice(0, 20)}. ${NOTHING}`);
    }
    const minor = decimalToMinor(request.amount, currency.data);
    if ("refusal" in minor) {
        return refusalAnswer(400, "invalid_amount", `--amount: ${minor.refusal}. ${NOTHING}`);
    }
    const askedRail = request.rail === undefined ? undefined : CardRailSchema.safeParse(request.rail);
    if (askedRail !== undefined && !askedRail.success) {
        return refusalAnswer(400, "invalid_rail", `--rail is issuing or link, got: ${(request.rail ?? "").slice(0, 20)}. ${NOTHING}`);
    }
    const rails = await deps.platform.cards([]);
    if (rails.kind === "unreached") {
        return refusalAnswer(502, "platform_unreached", `The platform could not be asked about cards (${rails.message}). ${NOTHING}`);
    }
    if (rails.kind === "refused") {
        return rails.status === 404
            ? refusalAnswer(404, "cards_unavailable", `This sandbox's platform does not make cards: its operator has not set card purchases up. ${NOTHING}`)
            : refusalAnswer(502, "platform_refused", `The platform would not say which card rails it offers (${rails.message}). ${NOTHING}`);
    }
    const rail = railFor(askedRail?.data, rails.value.rails, currency.data);
    if ("refusal" in rail) {
        return rail.refusal;
    }
    const limitMinor = cardLimitMinor(minor.minor, rails.value.rails.bufferPercent);
    return {
        rail: rail.rail,
        merchantUrl: request.merchantUrl,
        merchantHost: merchant.host,
        // Spelled from the minor units, so `23.4` and `23.40` are the one purchase.
        amount: minorToDecimal(minor.minor, currency.data),
        amountMinor: minor.minor,
        currency: currency.data,
        limit: minorToDecimal(limitMinor, currency.data),
        limitMinor,
        why: request.why,
        conversationId,
    };
};

// What the owner's card says under it once the platform answered: the card made, or why there is none to type yet.
const receiptOf = (requestId: string, answer: CliAnswer) => {
    if (answer.status === 200) {
        return { kind: "card_receipt" as const, requestId, outcome: "issued" as const };
    }
    return { kind: "card_receipt" as const, requestId, outcome: "failed" as const, reason: answer.status === 202 ? "waiting for the owner's yes in Link" : `the platform answered ${answer.status}` };
};

/** One `wallet card`: the card's names to type, or why there is none. */
export const gatedCard = async (deps: CardGateDeps, request: CardRequest): Promise<CliAnswer> => {
    const config = await deps.wallet();
    if (config === undefined) {
        return refusalAnswer(409, "no_wallet", `Card purchases are the wallet's, and this sandbox has none connected. Only the owner can connect one: \`capabilities request wallet --why "..."\` asks them. ${NOTHING}`);
    }
    const conversationId = request.conversationId ?? cardRun(deps, undefined)?.conversationId;
    if (conversationId === undefined) {
        return refusalAnswer(409, "no_conversation", `A card purchase needs a live conversation to ask the owner in, and none could be found. ${NOTHING}`);
    }
    const purchase = await purchaseOf(deps, request, conversationId);
    if (!("merchantHost" in purchase)) {
        return purchase;
    }
    const refused = async (type: string, message: string, status = 403): Promise<CliAnswer> => {
        await deps.store.record(purchase, "refused", type).catch((error: Error) => deps.warn("wallet cards: a refused purchase could not be recorded", error));
        toldCard(deps, "refused", purchase, type);
        return refusalAnswer(status, type, message);
    };
    const withheld = await deps.withheld?.(conversationId);
    if (withheld !== undefined) {
        return refused("out_of_reach", `${withheld} ${NOTHING}`);
    }
    if (patternsOf(config.deny).some((pattern) => hostCovers(pattern, purchase.merchantHost))) {
        return refused("denied_host", `${purchase.merchantHost} is on the wallet's deny list. ${NOTHING}`);
    }
    let cards: readonly CardPurchaseRow[];
    try {
        cards = await deps.store.all();
    } catch (error) {
        return refusalAnswer(500, "record_unreadable", `This purchase cannot be checked against the caps: ${errorMessage(error)}. ${NOTHING}`);
    }
    const over = await overCaps(deps, config, purchase, cards, (deps.now ?? Date.now)()).catch((error: Error) => `This purchase cannot be checked against the caps: ${errorMessage(error)}. ${NOTHING}`);
    if (over !== undefined) {
        return refused("over_cap", over);
    }
    const decision = deps.guardrails.rule("payments", purchase.currency === "usd" ? { amountUsd: purchase.amount } : {});
    if (decision.rule === "never") {
        return refused("refused_by_guardrails", `The owner's guardrails refuse payments from this sandbox. ${NOTHING} Do not look for another way to pay.`);
    }
    const because = decision.rule === "queue" ? `the owner's guardrails hold payments for them ${guardrailSourceWords(decision)}` : "every card purchase is the owner's to approve";
    const approval = await ownersCardApproval(deps, purchase, decision, because, request.signal);
    if (!isCardApproved(approval)) {
        return approval;
    }
    const answer = await issueApproved(deps, purchase, approval, request.signal);
    if (approval.by === "card") {
        approval.card.say(receiptOf(approval.card.requestId, answer));
    }
    return answer;
};
