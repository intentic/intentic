import { z } from "zod";
import { IssuingRailSchema, LinkRailSchema, WalletCardRailsSchema, WalletCardRowSchema } from "./ingress/wallet-card-schemas.js";
import { WalletApproverSchema } from "./schemas.js";

/* THE OWNER'S SIDE OF CARDS (2026-12-21; ingress/wallet-card-schemas.ts is the sandbox's). Over their session only: who the
 * Issuing cards are made out to, their Link wallet connected by Link's device sign-in, the cards made, and a card cancelled
 * by hand. Each approval of a purchase is `wallet.approve` with the `card` subject, like a payment's. */

// The cardholder Issuing cards are made out to, as Stripe holds it. `requirementsDue` names what Stripe still wants before
// it lets the cards be used (its `requirements.past_due`), in Stripe's own words.
export const WalletCardholderSchema = z.object({
    name: z.string(),
    country: z.string(),
    status: z.string(),
    requirementsDue: z.array(z.string()),
});
export type WalletCardholder = z.infer<typeof WalletCardholderSchema>;

// Setting the cardholder up, once. The name is printed on nothing (the cards are virtual) but Stripe checks it: letters
// and spaces only, at most 24 characters together. A phone number is required for EU cards (3D Secure codes go to it).
// `acceptTerms` is the owner's acceptance of the card issuer's authorized user terms, which Stripe records with the time
// and the address it came from.
export const WalletCardholderInputSchema = z.object({
    firstName: z.string().trim().min(1).max(60),
    lastName: z.string().trim().min(1).max(60),
    email: z.email().max(200),
    phone: z
        .string()
        .trim()
        .regex(/^\+[1-9]\d{6,14}$/)
        .optional(),
    address: z.object({
        line1: z.string().trim().min(1).max(200),
        line2: z.string().trim().max(200).optional(),
        city: z.string().trim().min(1).max(100),
        state: z.string().trim().max(100).optional(),
        postalCode: z.string().trim().min(1).max(20),
        country: z
            .string()
            .regex(/^[A-Za-z]{2}$/)
            .transform((code) => code.toUpperCase()),
    }),
    acceptTerms: z.literal(true),
});
export type WalletCardholderInput = z.input<typeof WalletCardholderInputSchema>;

// Link's device sign-in as the owner sees it: the page to open and the code it shows, until when.
export const WalletLinkStateSchema = z.object({
    state: z.enum(["disconnected", "pending", "connected", "denied", "expired"]),
    email: z.string().optional(),
    verificationUrl: z.string().optional(),
    userCode: z.string().optional(),
    expiresAt: z.string().optional(),
    // Seconds between two polls of `linkPoll` while pending.
    intervalSeconds: z.number().int().positive().optional(),
});
export type WalletLinkState = z.infer<typeof WalletLinkStateSchema>;

// The rails as the owner's page draws them: what the sandbox reads, plus the cardholder and the Link sign-in.
export const WalletCardsOwnerRailsSchema = WalletCardRailsSchema.extend({
    issuing: IssuingRailSchema.extend({ cardholder: WalletCardholderSchema.optional() }),
    link: LinkRailSchema.extend({ connection: WalletLinkStateSchema }),
});

// Everything the wallet page's cards section and a card offer's Approve read: the rails, whether an approval must carry a
// passkey (true where any of the owner's wallets asks for one), the passkeys that may give it, and the latest cards.
export const WalletCardsOwnerSchema = z.object({
    rails: WalletCardsOwnerRailsSchema,
    requirePasskey: z.boolean(),
    approvers: z.array(WalletApproverSchema),
    cards: z.array(WalletCardRowSchema),
});
export type WalletCardsOwner = z.infer<typeof WalletCardsOwnerSchema>;
