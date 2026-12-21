import type { CardCredentials, WalletCardIssueBody, WalletCardRails, WalletCardRow } from "@intentic/api-contract/ingress";
import { opt } from "../../opt.js";
import type { CardPlatform, PlatformAnswer } from "./card-platform.js";
import { type CardPurchaseRow, type CardStore, newPurchaseId, patchedRow } from "./card-store.js";

/* Fakes for the card gate's tests: a record with the real store's rules, and a platform that makes cards the way the
 * real one answers (api-contract ingress walletCard*), with what each call was asked kept for the test to read. */

export const memoryCardStore = (seed: readonly CardPurchaseRow[] = [], now: () => number = Date.now): CardStore & { readonly rows: CardPurchaseRow[] } => {
    const rows: CardPurchaseRow[] = [...seed];
    const opened = (purchase: Parameters<CardStore["open"]>[0], status: CardPurchaseRow["status"]): CardPurchaseRow => ({
        id: newPurchaseId(),
        at: now(),
        rail: purchase.rail,
        merchantUrl: purchase.merchantUrl,
        merchantHost: purchase.merchantHost,
        amount: purchase.amount,
        amountMinor: purchase.amountMinor,
        currency: purchase.currency,
        limit: purchase.limit,
        status,
        ...opt("why", purchase.why),
        ...opt("conversationId", purchase.conversationId),
    });
    return {
        rows,
        open: async (purchase, approval) => {
            const row = { ...opened(purchase, "issuing"), approval: approval.by, ...opt("approvalId", approval.approvalId) };
            rows.push(row);
            return row;
        },
        record: async (purchase, status, reason) => {
            rows.push({ ...opened(purchase, status), ...opt("reason", reason) });
        },
        update: async (id, patch) => {
            const index = rows.findIndex((row) => row.id === id);
            if (index < 0) {
                return undefined;
            }
            rows[index] = patchedRow(rows[index]!, patch);
            return rows[index];
        },
        all: async () => rows,
    };
};

export const CARD_DETAILS: CardCredentials = { number: "4242424242424242", cvc: "314", expMonth: 4, expYear: 2031, name: "Ada Lovelace" };

const READY_RAILS: WalletCardRails = {
    issuing: { available: true, ready: true, currency: "eur" },
    link: { available: true, ready: true },
    bufferPercent: 2,
    lifeMinutes: 15,
};

export interface FakePlatform extends CardPlatform {
    rails: WalletCardRails;
    // How the next issue call ends: a card in this status (with details where live), a refusal, or no answer at all.
    issueWith: { readonly kind: "card"; readonly status: WalletCardRow["status"] } | { readonly kind: "refused"; readonly status: number; readonly message: string } | { readonly kind: "unreached" };
    // The cards the platform made, by id, as it would answer them now.
    readonly made: Map<string, WalletCardRow>;
    readonly issued: WalletCardIssueBody[];
    readonly asked: { readonly route: string; readonly ids?: readonly string[] }[];
    // Whether the cards route answers at all (404 for a platform that does not make cards).
    cardsOff: boolean;
    unreachable: boolean;
}

export const fakePlatform = (now: () => number = Date.now): FakePlatform => {
    let next = 0;
    const platform: FakePlatform = {
        rails: READY_RAILS,
        issueWith: { kind: "card", status: "live" },
        made: new Map(),
        issued: [],
        asked: [],
        cardsOff: false,
        unreachable: false,
        cards: async (ids) => {
            platform.asked.push({ route: "cards", ...opt("ids", ids) });
            if (platform.unreachable) {
                return { kind: "unreached", message: "the platform could not be reached, nothing was read" };
            }
            if (platform.cardsOff) {
                return { kind: "refused", status: 404, message: "Not Found" };
            }
            const cards = [...platform.made.values()].filter((card) => ids === undefined || ids.length === 0 || ids.includes(card.id) || (card.purchaseId !== undefined && ids.includes(card.purchaseId)));
            return { kind: "ok", value: { rails: platform.rails, cards: ids !== undefined && ids.length === 0 ? [] : cards } };
        },
        issue: async (body) => {
            platform.issued.push(body);
            const existing = [...platform.made.values()].find((card) => card.purchaseId === body.purchaseId);
            if (existing !== undefined) {
                return { kind: "ok", value: { card: existing, ...opt("credentials", existing.status === "live" ? CARD_DETAILS : undefined) } };
            }
            const ending = platform.issueWith;
            if (ending.kind === "refused") {
                return { kind: "refused", status: ending.status, message: ending.message };
            }
            next += 1;
            const card: WalletCardRow = {
                id: `ic_${next}`,
                purchaseId: body.purchaseId,
                rail: body.rail,
                status: ending.kind === "card" ? ending.status : "live",
                merchantHost: new URL(body.merchantUrl).hostname,
                merchantUrl: body.merchantUrl,
                amountMinor: body.amountMinor,
                limitMinor: Math.ceil(body.amountMinor * 1.02),
                currency: String(body.currency).toLowerCase(),
                last4: "4242",
                brand: "visa",
                expMonth: CARD_DETAILS.expMonth,
                expYear: CARD_DETAILS.expYear,
                expiresAt: new Date(now() + 15 * 60_000).toISOString(),
                createdAt: new Date(now()).toISOString(),
                approved: "session",
                ...opt("approvalUrl", ending.kind === "card" && ending.status === "pending" ? "https://app.link.com/approve/lsrq_1" : undefined),
            };
            platform.made.set(card.id, card);
            if (ending.kind === "unreached") {
                // Made, but the answer never came back.
                return { kind: "unreached", message: "the platform could not be reached, whether a card was made is not known yet" };
            }
            return { kind: "ok", value: { card, ...opt("credentials", card.status === "live" ? CARD_DETAILS : undefined) } };
        },
        credentials: async (cardId): Promise<PlatformAnswer<{ card: WalletCardRow; credentials?: CardCredentials }>> => {
            platform.asked.push({ route: "credentials", ids: [cardId] });
            const card = platform.made.get(cardId);
            if (card === undefined) {
                return { kind: "refused", status: 404, message: "no such card" };
            }
            if (card.status === "pending") {
                return { kind: "ok", value: { card } };
            }
            return card.status === "live" ? { kind: "ok", value: { card, credentials: CARD_DETAILS } } : { kind: "refused", status: 409, message: `the card is ${card.status}` };
        },
        cancel: async (cardId) => {
            const card = platform.made.get(cardId);
            if (card === undefined) {
                return { kind: "refused", status: 404, message: "no such card" };
            }
            const cancelled: WalletCardRow = card.status === "live" || card.status === "pending" ? { ...card, status: "canceled", reason: "cancelled by the sandbox" } : card;
            platform.made.set(cardId, cancelled);
            return { kind: "ok", value: cancelled };
        },
    };
    return platform;
};

/** Moves a card the fake platform made, as the rail would (Link's yes, a purchase, its end). */
export const moveCard = (platform: FakePlatform, cardId: string, status: WalletCardRow["status"], more: Partial<WalletCardRow> = {}): void => {
    const card = platform.made.get(cardId);
    if (card !== undefined) {
        platform.made.set(cardId, { ...card, status, ...more });
    }
};
