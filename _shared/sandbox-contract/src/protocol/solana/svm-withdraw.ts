import {
    ASSOCIATED_TOKEN_PROGRAM,
    associatedTokenAddress,
    base58Decode,
    type BuiltSvmTransfer,
    COMPUTE_BUDGET_PROGRAM,
    concat,
    decodeSvmBase64,
    encodeSvmMessage,
    encodeSvmTransaction,
    isSignedAs,
    onCurve,
    SET_COMPUTE_UNIT_LIMIT,
    SET_COMPUTE_UNIT_PRICE,
    svmMessageHash,
    type SvmMessage,
    toBase64,
    TOKEN_PROGRAM,
    TRANSFER_CHECKED,
    u32le,
    u64le,
} from "./x402-svm.js";

/* THE OWNER'S WITHDRAWAL ON SOLANA (2026-12-21): USDC leaving a member's wallet for an address of the owner's. The
 * member's account holds no SOL, so a platform account (the relayer) pays the fee and signs first, as the fee payer; the
 * member's account signs as the transfer's authority. Four instructions in a v0 message:
 *   SetComputeUnitLimit, SetComputeUnitPrice;
 *   the associated-token program's CreateIdempotent (instruction 1; accounts: funding [writable, signer], the associated
 *   account [writable], its wallet, the mint, the System program, the token program), which makes the recipient's USDC
 *   account with the relayer paying its rent where it has none and does nothing where it has one (it fails only where the
 *   account exists under another owner);
 *   one SPL TransferChecked of the amount from the member's associated account to the recipient's.
 * The platform builds, signs and sends it itself (wallet-withdraw.ts); nothing here comes from a sandbox. */

export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const CREATE_IDEMPOTENT = 1;

// The compute a withdrawal may use: simulated on devnet (2026-12-21), one that makes the recipient's account used 13,923
// to 19,923 units (the account's creation 13,518 to 19,518 of them, more for an address whose derivation takes more
// bumps), so three times that leaves room for a token program that charges more on another cluster.
export const WITHDRAW_COMPUTE_UNIT_LIMIT = 60_000;
// The relayer's priority fee, microlamports a unit: at the limit 6,000 lamports over the two signatures' 10,000, so a
// withdrawal lands promptly for well under a cent of SOL.
export const WITHDRAW_COMPUTE_UNIT_PRICE_MICROLAMPORTS = 100_000n;

// Whether `address` can be a wallet's key: base58 of 32 bytes on the Ed25519 curve. A token account or any other
// program-derived address lies off it, and USDC sent to "its" associated account would be owned by an address no key
// signs for.
export const isWalletKey = (address: string): boolean => {
    const bytes = address.length <= 44 ? base58Decode(address) : undefined;
    return bytes?.length === 32 && onCurve(bytes);
};

export interface SvmWithdrawalPlan {
    // The platform's relayer: pays the fee and, where the recipient has no USDC account yet, its rent.
    readonly feePayer: string;
    // The member's wallet, the transfer's authority.
    readonly owner: string;
    // The owner's address the money goes to: a wallet, whose associated USDC account receives it.
    readonly to: string;
    readonly mint: string;
    readonly decimals: number;
    readonly amount: bigint;
    readonly blockhash: string;
}

/* Accounts in the order the runtime reads them: the writable signer (the relayer), the read-only signer (the member's
 * wallet), the writable others (the two token accounts), the read-only others (the recipient's wallet, the mint and the
 * four programs). */
export const buildSvmWithdrawal = (plan: SvmWithdrawalPlan): BuiltSvmTransfer => {
    const accounts = [
        plan.feePayer,
        plan.owner,
        associatedTokenAddress(plan.owner, plan.mint),
        associatedTokenAddress(plan.to, plan.mint),
        plan.to,
        plan.mint,
        SYSTEM_PROGRAM,
        TOKEN_PROGRAM,
        ASSOCIATED_TOKEN_PROGRAM,
        COMPUTE_BUDGET_PROGRAM,
    ];
    if (new Set(accounts).size !== accounts.length) {
        throw new Error("the relayer, the member's wallet and the recipient must be three different accounts");
    }
    const message: SvmMessage = {
        version: 0,
        header: { requiredSignatures: 2, readonlySigned: 1, readonlyUnsigned: 6 },
        accounts,
        blockhash: plan.blockhash,
        instructions: [
            { programIdIndex: 9, accounts: [], data: concat([Uint8Array.of(SET_COMPUTE_UNIT_LIMIT), u32le(WITHDRAW_COMPUTE_UNIT_LIMIT)]) },
            { programIdIndex: 9, accounts: [], data: concat([Uint8Array.of(SET_COMPUTE_UNIT_PRICE), u64le(WITHDRAW_COMPUTE_UNIT_PRICE_MICROLAMPORTS)]) },
            { programIdIndex: 8, accounts: [0, 3, 4, 5, 6, 7], data: Uint8Array.of(CREATE_IDEMPOTENT) },
            { programIdIndex: 7, accounts: [2, 5, 3, 1], data: concat([Uint8Array.of(TRANSFER_CHECKED), u64le(plan.amount), Uint8Array.of(plan.decimals)]) },
        ],
        lookups: 0,
    };
    const messageBytes = encodeSvmMessage(message);
    const wire = encodeSvmTransaction([new Uint8Array(64), new Uint8Array(64)], messageBytes);
    return { message, messageBytes, transaction: toBase64(wire), messageHash: svmMessageHash(messageBytes) };
};

// The signature `signer` put on `messageBytes`, read off a custody provider's answer (base64), or undefined where the
// answer is not that message signed by that key.
export const signatureOf = (base64: string, messageBytes: Uint8Array, signer: string): Uint8Array | undefined => {
    if (!isSignedAs(base64, messageBytes, signer)) {
        return undefined;
    }
    const signed = decodeSvmBase64(base64);
    return signed.signatures[signed.message.accounts.indexOf(signer)];
};

// The wire transaction, base64, with each signer's signature in its slot (the fee payer's first).
export const assembleSvm = (messageBytes: Uint8Array, signatures: readonly Uint8Array[]): string => toBase64(encodeSvmTransaction(signatures, messageBytes));
