import { randomBytes } from "node:crypto";
import { CardRailSchema } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import type { WalletCardRow } from "@intentic/api-contract/ingress";
import { z } from "zod";
import { opt } from "../../opt.js";
import { defineDocument } from "../../store/evolution/documents.js";
import { openEntries } from "../../store/open-document.js";
import { stateRelPath } from "../../state-paths.js";

/* THE SANDBOX'S RECORD OF ITS CARD PURCHASES (2026-12-21). One row per `wallet card` that reached the owner's policy: what
 * was asked (merchant, amount, currency, rail, why), what the owner and the platform answered, and what became of the card.
 * Never a card's number, CVC or expiry (secrets/cards/card-secrets.ts holds those in memory while the card is live). What `wallet cards`
 * prints, what the daily caps count for a purchase in dollars, and what reconciling closes (card-reconcile.ts).
 * A row opens `issuing` before the platform is asked to make the card, so a daemon that dies mid-call finds it and asks
 * the platform what it made rather than asking for a second card; `uncertain` is the same after a call that went
 * unanswered. Neither is ever retried: the platform's record (ingress `walletCards`, by purchase id) closes it. */

const ROWS_CAP = 500;
const WHY_MAX = 280;

export const CARD_PURCHASE_STATUSES = [
    // Approved; the platform is being asked for the card, or was and did not answer: what it made is not known yet.
    "issuing",
    "uncertain",
    // The platform's own statuses (api-contract ingress WALLET_CARD_STATUSES).
    "pending",
    "live",
    "used",
    "canceled",
    "expired",
    "failed",
    // No card was asked for: the owner skipped it, nobody answered, or policy refused it.
    "declined",
    "unanswered",
    "refused",
] as const;
export type CardPurchaseStatus = (typeof CARD_PURCHASE_STATUSES)[number];

export const CardPurchaseRowSchema = z.object({
    // The purchase's id, also the platform's `purchaseId` and the stem of its card's secret names.
    id: z.string(),
    // Epoch ms, when the row opened.
    at: z.number(),
    rail: CardRailSchema,
    merchantUrl: z.string(),
    merchantHost: z.string(),
    // The amount as the agent gave it, the same in minor units, ISO 4217 lowercase, and the most the card may take.
    amount: z.string(),
    amountMinor: z.number().int(),
    currency: z.string(),
    limit: z.string(),
    status: z.enum(CARD_PURCHASE_STATUSES),
    why: z.string().optional(),
    conversationId: z.string().optional(),
    // How the owner let it through, and their approval on the platform.
    approval: z.enum(["card", "need"]).optional(),
    approvalId: z.string().optional(),
    // The platform's card, once it said.
    cardId: z.string().optional(),
    last4: z.string().optional(),
    brand: z.string().optional(),
    expMonth: z.number().int().optional(),
    expYear: z.number().int().optional(),
    // ISO, when the card stops being usable unspent.
    expiresAt: z.string().optional(),
    // A Link card waiting for the owner's yes in Link.
    approvalUrl: z.string().optional(),
    spentMinor: z.number().int().optional(),
    merchantName: z.string().optional(),
    // Why it was refused, failed or cancelled, in a few words.
    reason: z.string().optional(),
});
export type CardPurchaseRow = z.infer<typeof CardPurchaseRowSchema>;

export const walletCardsDocument = defineDocument({
    path: stateRelPath(".intentic/records/wallet-cards.json"),
    schema: CardPurchaseRowSchema,
    granularity: "entries",
});

// What the gate knows of a purchase when it opens its row.
export interface OpenedPurchase {
    readonly rail: CardPurchaseRow["rail"];
    readonly merchantUrl: string;
    readonly merchantHost: string;
    readonly amount: string;
    readonly amountMinor: number;
    readonly currency: string;
    readonly limit: string;
    readonly why: string | undefined;
    readonly conversationId: string | undefined;
}

// What may change on a row after it opened.
export type PurchasePatch = Partial<Omit<CardPurchaseRow, "id" | "at" | "rail" | "merchantUrl" | "merchantHost" | "amount" | "amountMinor" | "currency" | "limit">>;

export interface CardStore {
    // A row `issuing`, before the platform is asked; throws where it cannot be written, which refuses the purchase.
    readonly open: (purchase: OpenedPurchase, approval: { readonly by: "card" | "need"; readonly approvalId?: string | undefined }) => Promise<CardPurchaseRow>;
    // A purchase that never reached the platform, in one write.
    readonly record: (purchase: OpenedPurchase, status: "declined" | "unanswered" | "refused", reason?: string) => Promise<void>;
    // Moves a row on by `moves`; a row already final keeps its status (a late writer cannot reopen what closed).
    readonly update: (id: string, patch: PurchasePatch) => Promise<CardPurchaseRow | undefined>;
    readonly all: () => Promise<readonly CardPurchaseRow[]>;
}

// Whether the platform may still make or charge the row's card: what reconciling looks at and the caps hold against.
export const purchaseOpen = (status: CardPurchaseStatus): boolean => status === "issuing" || status === "uncertain" || status === "pending" || status === "live";

// Whether a status says money may have moved or still may: open, or used.
const holdsSpend = (status: CardPurchaseStatus): boolean => purchaseOpen(status) || status === "used";

// Where a row may go from where it is: open rows anywhere (a Link card goes pending to live; an uncertain issue to
// whatever the platform made), final rows nowhere.
export const purchaseMoves = (from: CardPurchaseStatus, to: CardPurchaseStatus): boolean => {
    if (from === to) {
        return true;
    }
    if (from === "issuing" || from === "uncertain") {
        return true;
    }
    if (from === "pending") {
        return to !== "issuing" && to !== "uncertain";
    }
    if (from === "live") {
        return to === "used" || to === "canceled" || to === "expired" || to === "failed";
    }
    return false;
};

/** A row with what the platform said of its card. Pure. */
export const platformPatch = (card: WalletCardRow): PurchasePatch => ({
    status: card.status,
    cardId: card.id,
    ...opt("last4", card.last4),
    ...opt("brand", card.brand),
    ...opt("expMonth", card.expMonth),
    ...opt("expYear", card.expYear),
    expiresAt: card.expiresAt,
    ...opt("approvalUrl", card.approvalUrl),
    ...opt("spentMinor", card.spentMinor),
    ...opt("merchantName", card.merchantName),
    ...opt("reason", card.reason),
});

/** One row moved on by a patch, where its status may move; otherwise only its facts are filled. Pure. */
export const patchedRow = (row: CardPurchaseRow, patch: PurchasePatch): CardPurchaseRow => {
    const status = patch.status === undefined || purchaseMoves(row.status, patch.status) ? (patch.status ?? row.status) : row.status;
    return { ...row, ...patch, status };
};

/** Today's card purchases in USD minor units (cents) that hold spend, for the daily caps; other currencies are not counted. Pure. */
export const usdCardCentsToday = (rows: readonly CardPurchaseRow[], nowMs: number, conversationId?: string): number => {
    const today = utcDayOf(nowMs);
    let total = 0;
    for (const row of rows) {
        if (row.currency === "usd" && holdsSpend(row.status) && utcDayOf(row.at) === today && (conversationId === undefined || row.conversationId === conversationId)) {
            total += row.amountMinor;
        }
    }
    return total;
};

// The rows kept past the cap: the oldest closed ones go first, never one still open.
const trimRows = (rows: readonly CardPurchaseRow[], cap: number): CardPurchaseRow[] => {
    let excess = rows.length - cap;
    if (excess <= 0) {
        return [...rows];
    }
    return rows.filter((row) => {
        if (excess > 0 && !purchaseOpen(row.status)) {
            excess -= 1;
            return false;
        }
        return true;
    });
};

// A fresh purchase id: twelve hex digits, which the platform's purchaseId (8..64) and the secret names both take.
export const newPurchaseId = (): string => randomBytes(6).toString("hex");

const rowOf = (purchase: OpenedPurchase, at: number, status: CardPurchaseStatus): CardPurchaseRow => ({
    id: newPurchaseId(),
    at,
    rail: purchase.rail,
    merchantUrl: purchase.merchantUrl,
    merchantHost: purchase.merchantHost,
    amount: purchase.amount,
    amountMinor: purchase.amountMinor,
    currency: purchase.currency,
    limit: purchase.limit,
    status,
    ...opt("why", purchase.why?.slice(0, WHY_MAX)),
    ...opt("conversationId", purchase.conversationId),
});

export const fileCardStore = (path: string, now: () => number = Date.now, cap = ROWS_CAP): CardStore => {
    const file = openEntries(walletCardsDocument, path, {
        mode: 0o600,
        // Today's card spend and the cards still open live only here.
        onUnreadable: "refuse",
    });
    const append = async (row: CardPurchaseRow): Promise<void> => {
        await file.update((rows) => trimRows([...rows, row], cap));
    };
    return {
        open: async (purchase, approval) => {
            const row = { ...rowOf(purchase, now(), "issuing"), approval: approval.by, ...opt("approvalId", approval.approvalId) };
            await append(row);
            return row;
        },
        record: (purchase, status, reason) => append({ ...rowOf(purchase, now(), status), ...opt("reason", reason) }),
        update: async (id, patch) => {
            let moved: CardPurchaseRow | undefined;
            await file.update((rows) =>
                rows.map((row) => {
                    if (row.id !== id) {
                        return row;
                    }
                    moved = patchedRow(row, patch);
                    return moved;
                }),
            );
            return moved;
        },
        all: async () => {
            const state = await file.state();
            if (state.unreadable) {
                throw new Error(`the card purchase record could not be read (${state.detail}), so today's card spending is unknown`);
            }
            return state.value;
        },
    };
};
