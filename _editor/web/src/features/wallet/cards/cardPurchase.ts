import { type CardRail, formatMoney } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import { t } from "@intentic/ui/i18n";
import type { CardFact } from "../../../components/card/ChatCardFacts.vue";

// ONE CARD PURCHASE AS AN ASK SHOWS IT: the chat's card offer (ChatCardOfferCard) and a card purchase the guardrails
// queued (NeedQueuedCall) draw the same facts in the same words, from what the daemon read off the agent's ask
// (sandbox-contract events/requests.ts CardOfferSchema, schemas/queued-need.ts). Pure.

/** What both asks carry: the fields the owner's approval binds to, and what the card would take. */
export interface CardPurchase {
    readonly rail: CardRail;
    readonly merchantUrl: string;
    readonly merchantHost: string;
    readonly amountMinor: number;
    readonly currency: string;
    /** The most the card may take, the amount plus the platform's buffer, in the currency's own decimals. */
    readonly limit: string;
}

/** The amount the approval binds, from its minor units: "23.40 EUR". */
export const purchaseAmount = (purchase: Pick<CardPurchase, `amountMinor` | `currency`>): string =>
    formatMoney(purchase.amountMinor, purchase.currency);

/** The rail as an ask names it. */
const railWords = (rail: CardRail): string => (rail === `link` ? t(`wallet.purchase.railLink`) : t(`wallet.purchase.railIssuing`));

/**
 * The merchant and the card, as facts in one column. The host is shown whole and first, the page in full under it: a
 * lookalike host is how the wrong shop gets paid, and the card's number goes to a page on that host and nowhere else.
 */
export const purchaseFacts = (purchase: CardPurchase, { page = true }: { readonly page?: boolean } = {}): CardFact[] => [
    { key: `merchant`, label: t(`wallet.purchase.merchant`), value: purchase.merchantHost, mono: true },
    ...(page ? [{ key: `page`, label: t(`wallet.purchase.page`), value: purchase.merchantUrl, mono: true }] : []),
    {
        key: `limit`,
        label: t(`wallet.purchase.limit`),
        value: t(`wallet.purchase.limitValue`, { limit: `${purchase.limit} ${purchase.currency.toUpperCase()}` }),
    },
    { key: `rail`, label: t(`wallet.purchase.card`), value: railWords(purchase.rail) },
];
