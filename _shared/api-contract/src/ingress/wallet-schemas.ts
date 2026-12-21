import { z } from "zod";

/* THE X402 WALLET'S SIGNER, as the sandbox asks it over its connect token (routes.ts `wallet*`): the owner's wallet on a
 * network, a signature for one payment (an EIP-3009 authorization on Base, a transaction on Solana), what became of it,
 * and the numbers the signer will judge the next payment by. Split from ingress-schemas.ts on 2026-12-21. */

// Dollars to no more places than USDC's six decimals, so no amount a caller states is cut on its way to atomic units.
const UsdSchema = z.string().regex(/^\d+(\.\d{1,6})?$/);
const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export const WalletEnsureBodySchema = z.object({ network: z.string() });
export const WalletAddressSchema = z.object({ address: z.string() });
// One EIP-3009 transferWithAuthorization to sign: the EIP-712 domain off the challenge, so the platform signs what the
// facilitator will check, and the amount and host for the platform's own ledger row.
export const WalletSignBodySchema = z.object({
    network: z.string(),
    asset: z.string(),
    domainName: z.string().min(1),
    domainVersion: z.string().min(1),
    amountUsd: UsdSchema,
    host: z.string().min(1),
    authorization: z.object({
        from: z.string().regex(HEX_ADDRESS),
        to: z.string().regex(HEX_ADDRESS),
        value: z.string().regex(/^\d+$/),
        validAfter: z.string().regex(/^\d+$/),
        validBefore: z.string().regex(/^\d+$/),
        nonce: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
    }),
    // (2026-12-21) The owner's approval for this payment, made on the platform from their own browser or phone
    // (api `wallet.approve`). Required where the amount is over the wallet's "pay without asking" ceiling or the host is
    // off its allow list; the platform answers 428 `approval_required` without one. An approval is spent by the one
    // signature it releases.
    approvalId: z.string().min(1).max(64).optional(),
    // The sandbox conversation asking, for the owner's history only; never a grant of anything.
    conversationId: z.string().min(1).max(200).optional(),
});
export type WalletSignBody = z.input<typeof WalletSignBodySchema>;
// `paymentId` names the platform's row for this signature, what `walletSettle` and `walletPayments` speak of. Absent
// from a platform before 2026-12-21.
export const WalletSignatureSchema = z.object({ signature: z.string(), paymentId: z.string().optional() });

// (2026-12-21) One x402 payment on Solana to sign: the transaction as the daemon built it, unsigned
// (sandbox-contract protocol/solana/x402-svm.ts), with the recipient, amount and host the owner's policy and approval
// are judged by. The platform decodes the transaction and checks every instruction against these and its own table
// (the network's USDC mint, this account's wallet) before its custody provider signs; the stated fields are only ever
// used to refuse.
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const WalletSignSvmBodySchema = z.object({
    network: z.string(),
    // Base64 of the wire transaction, every signature slot empty. Solana caps a transaction at 1232 bytes.
    transaction: z.string().min(1).max(2048),
    payTo: z.string().regex(SOLANA_ADDRESS),
    amountUsd: UsdSchema,
    host: z.string().min(1),
    approvalId: z.string().min(1).max(64).optional(),
    conversationId: z.string().min(1).max(200).optional(),
});
export type WalletSignSvmBody = z.input<typeof WalletSignSvmBodySchema>;
// The same transaction with this wallet's signature in its slot, the fee payer's still empty for the endpoint's sponsor.
export const WalletSvmSignatureSchema = z.object({ transaction: z.string(), paymentId: z.string() });

// Where one signed payment stands, as the platform keeps it:
//   signed   the authorization left the platform and may still be settled (it counts against the daily cap);
//   settled  the token contract shows the nonce used: the money moved;
//   expired  the authorization's window passed with its nonce unused: nothing moved, the cap is freed.
// Only the chain moves a row out of `signed` (the platform's reconcile reads `authorizationState`); a sandbox's report
// adds the transaction hash and hastens the read, never decides the outcome.
export const WALLET_PAYMENT_STATUSES = ["signed", "settled", "expired"] as const;
export const WalletPaymentStatusSchema = z.enum(WALLET_PAYMENT_STATUSES);
export type WalletPaymentStatus = z.infer<typeof WalletPaymentStatusSchema>;
export const WalletPaymentRowSchema = z.object({
    id: z.string(),
    network: z.string(),
    kind: z.enum(["x402", "withdraw"]),
    amountUsd: UsdSchema,
    host: z.string(),
    payTo: z.string(),
    status: WalletPaymentStatusSchema,
    transaction: z.string().optional(),
    createdAt: z.string(),
    validBefore: z.string(),
    approved: z.enum(["unasked", "session", "passkey"]),
});
export type WalletPaymentRow = z.infer<typeof WalletPaymentRowSchema>;

// What the daemon saw after its paid retry: `settled` with the endpoint's transaction hash, or `unknown` when the endpoint
// failed, refused or never answered after the signature left. Either way the platform asks the chain.
export const WalletSettleBodySchema = z.object({
    paymentId: z.string().min(1).max(64),
    seen: z.enum(["settled", "unknown"]),
    // An EVM transaction hash, or (2026-12-21) a Solana transaction's signature in base58.
    transaction: z
        .string()
        .regex(/^(?:0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{64,88})$/)
        .optional(),
});
export type WalletSettleBody = z.input<typeof WalletSettleBodySchema>;

// The owner's recent payments on a network, newest first, at most `limit` (default 50), optionally only the ids named
// (the daemon's reconcile of the rows it still holds as pending or uncertain).
export const WalletPaymentsBodySchema = z.object({
    network: z.string(),
    ids: z.array(z.string().min(1).max(64)).max(200).optional(),
    limit: z.number().int().min(1).max(500).optional(),
});
export const WalletPaymentsSchema = z.object({ payments: z.array(WalletPaymentRowSchema) });

// The wallet as the signer will judge the next payment: the owner's numbers as the platform holds them (the truth the
// sandbox's copy follows), today's spend by the platform's own rows, and the balance read off the chain (absent when the
// chain could not be read).
export const WalletStatusBodySchema = z.object({ network: z.string() });
export const WalletSignerStatusSchema = z.object({
    network: z.string(),
    address: z.string(),
    perPaymentMaxUsd: UsdSchema,
    dailyCapUsd: UsdSchema,
    unaskedMaxUsd: UsdSchema,
    allowHosts: z.array(z.string()),
    denyHosts: z.array(z.string()),
    requirePasskey: z.boolean(),
    spentTodayUsd: UsdSchema,
    balanceUsd: UsdSchema.optional(),
});
export type WalletSignerStatus = z.infer<typeof WalletSignerStatusSchema>;
