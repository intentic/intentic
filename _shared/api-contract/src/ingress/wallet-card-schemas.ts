import { AmountMinorSchema, CardRailSchema, CurrencySchema } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import { z } from "zod";

/* CARDS FOR ONE PURCHASE EACH (2026-12-21; sandbox-contract protocol/cards/card-purchase.ts). The platform makes a card against
 * the owner's approval of exactly one purchase (subject `card`, protocol/wallet/wallet-approval.ts): a Stripe Issuing virtual card
 * limited to the approved amount plus a small buffer, or a card from the owner's Link wallet, which Link asks them to
 * approve again in its own app. A card lives for minutes and is spent by the first purchase. The sandbox that asked reads
 * its number, CVC and expiry once it is live, and never anyone else; the owner's editor reads only the row. */

// Where one card stands:
//   pending   made, not usable yet: a Link card waiting for the owner's yes in Link;
//   live      usable now, until its `expiresAt` or its first purchase;
//   used      a purchase was authorized on it; the card is then cancelled, so nothing else can be;
//   canceled  cancelled unused (by the owner, the sandbox, or because the card's life ran out before a purchase);
//   expired   Link's approval window or the card's own life passed unused;
//   failed    no card exists: the rail refused, or the owner declined in Link.
export const WALLET_CARD_STATUSES = ["pending", "live", "used", "canceled", "expired", "failed"] as const;
export const WalletCardStatusSchema = z.enum(WALLET_CARD_STATUSES);
export type WalletCardStatus = z.infer<typeof WalletCardStatusSchema>;

// Whether a card in this status may still be charged, or may become chargeable: what the sandbox keeps its details for.
export const cardStillOpen = (status: WalletCardStatus): boolean => status === "pending" || status === "live";

export const WalletCardRowSchema = z.object({
    id: z.string(),
    // The sandbox's own name for the purchase (WalletCardIssueBodySchema), on rows answered to the sandbox.
    purchaseId: z.string().optional(),
    rail: CardRailSchema,
    status: WalletCardStatusSchema,
    merchantHost: z.string(),
    merchantUrl: z.string(),
    amountMinor: z.number().int(),
    // What the card may take in all: the approved amount plus the platform's buffer.
    limitMinor: z.number().int(),
    currency: z.string(),
    last4: z.string().optional(),
    brand: z.string().optional(),
    expMonth: z.number().int().optional(),
    expYear: z.number().int().optional(),
    // When the card stops being usable unspent, whatever its printed expiry says.
    expiresAt: z.string(),
    createdAt: z.string(),
    usedAt: z.string().optional(),
    // What the merchant took, in the card's currency, as the rail reported it; and the merchant as the card network named it.
    spentMinor: z.number().int().optional(),
    merchantName: z.string().optional(),
    // A Link card waiting for the owner's yes in Link: where they give it.
    approvalUrl: z.string().optional(),
    // Why a card failed or was cancelled, in a few words.
    reason: z.string().optional(),
    approved: z.enum(["session", "passkey"]),
    sandboxId: z.string().optional(),
    conversationId: z.string().optional(),
});
export type WalletCardRow = z.infer<typeof WalletCardRowSchema>;

// The card's details, served only to the sandbox that asked for it, only while it is live.
export const CardCredentialsSchema = z.object({
    number: z.string().regex(/^\d{12,19}$/),
    cvc: z.string().regex(/^\d{3,4}$/),
    expMonth: z.number().int().min(1).max(12),
    expYear: z.number().int().min(2000).max(2200),
    name: z.string().max(200),
});
export type CardCredentials = z.infer<typeof CardCredentialsSchema>;

// What each rail can do on this platform for this owner: offered at all (the operator configured it), and set up for them
// (a cardholder on file; a Link wallet connected). `currency` is the one Issuing cards are made in.
export const IssuingRailSchema = z.object({ available: z.boolean(), ready: z.boolean(), currency: z.string().optional() });
export const LinkRailSchema = z.object({ available: z.boolean(), ready: z.boolean() });
export const WalletCardRailsSchema = z.object({
    issuing: IssuingRailSchema,
    link: LinkRailSchema,
    // The buffer over an approved amount a card may take, percent, and how long a live card lasts unspent.
    bufferPercent: z.number().min(0),
    lifeMinutes: z.number().int().positive(),
});
export type WalletCardRails = z.infer<typeof WalletCardRailsSchema>;

/* The sandbox's door, under its connect token. */

// The rails as they stand for this owner, and the cards named (or the latest), newest first. An id names a card by its
// own id or by the purchaseId it was made for, so a sandbox whose issue call went unanswered can find what became of it
// without asking again.
export const WalletCardsBodySchema = z.object({
    ids: z.array(z.string().min(1).max(64)).max(200).optional(),
    limit: z.number().int().min(1).max(200).optional(),
});
export const WalletCardsSchema = z.object({ rails: WalletCardRailsSchema, cards: z.array(WalletCardRowSchema) });
export type WalletCards = z.infer<typeof WalletCardsSchema>;

// One card, made against the owner's approval of exactly this purchase. `purchaseId` is the sandbox's own name for the
// purchase: asked again with the same one (an answer lost on the way), the platform answers the card it already made.
export const WalletCardIssueBodySchema = z.object({
    approvalId: z.string().min(1).max(64),
    purchaseId: z.string().min(8).max(64),
    rail: CardRailSchema,
    merchantUrl: z.string().url().max(2000),
    amountMinor: AmountMinorSchema,
    currency: CurrencySchema,
    // The agent's case, which Link shows the owner when it asks them (Link wants at least 100 characters there; the
    // platform pads it with the purchase's own facts).
    why: z.string().max(500).optional(),
    conversationId: z.string().min(1).max(200).optional(),
});
export type WalletCardIssueBody = z.input<typeof WalletCardIssueBodySchema>;

// The card, and its details where it is live already (an Issuing card is, at once; a Link card once the owner said yes in Link).
export const WalletCardIssuedSchema = z.object({ card: WalletCardRowSchema, credentials: CardCredentialsSchema.optional() });
export type WalletCardIssued = z.infer<typeof WalletCardIssuedSchema>;

export const WalletCardIdBodySchema = z.object({ cardId: z.string().min(1).max(64) });
