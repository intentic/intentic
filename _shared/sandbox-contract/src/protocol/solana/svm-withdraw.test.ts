import { ed25519 } from "@noble/curves/ed25519.js";
import { SOLANA_USDC_NETWORKS } from "../x402.js";
import {
    assembleSvm,
    buildSvmWithdrawal,
    isWalletKey,
    signatureOf,
    SYSTEM_PROGRAM,
    WITHDRAW_COMPUTE_UNIT_LIMIT,
    WITHDRAW_COMPUTE_UNIT_PRICE_MICROLAMPORTS,
} from "./svm-withdraw.js";
import {
    ASSOCIATED_TOKEN_PROGRAM,
    associatedTokenAddress,
    base58Encode,
    COMPUTE_BUDGET_PROGRAM,
    decodeSvmBase64,
    encodeSvmTransaction,
    svmSignedBy,
    toBase64,
    TOKEN_PROGRAM,
} from "./x402-svm.js";

// The platform builds a withdrawal, has two keys sign it and sends it; these pin the bytes the chain reads.

const keyPair = () => {
    const secret = ed25519.utils.randomSecretKey();
    return { secret, address: base58Encode(ed25519.getPublicKey(secret)) };
};

const RELAYER = keyPair();
const MEMBER = keyPair();
const RECIPIENT = keyPair().address;
const MINT = SOLANA_USDC_NETWORKS[0]!.asset;
const BLOCKHASH = base58Encode(Uint8Array.from({ length: 32 }, (_, index) => index + 7));

const plan = (over: Partial<Parameters<typeof buildSvmWithdrawal>[0]> = {}) => ({
    feePayer: RELAYER.address,
    owner: MEMBER.address,
    to: RECIPIENT,
    mint: MINT,
    decimals: 6,
    amount: 2_500_000n,
    blockhash: BLOCKHASH,
    ...over,
});

const u64 = (value: bigint): number[] => Array.from({ length: 8 }, (_, index) => Number((value >> BigInt(8 * index)) & 0xffn));

// What a custody provider answers: the transaction with the key's signature in the key's slot.
const signedBy = (messageBytes: Uint8Array, signer: { secret: Uint8Array; address: string }, slot: number): string => {
    const slots = [new Uint8Array(64), new Uint8Array(64)];
    slots[slot] = ed25519.sign(messageBytes, signer.secret);
    return toBase64(encodeSvmTransaction(slots, messageBytes));
};

describe("buildSvmWithdrawal", () => {
    it("lays out the relayer as fee payer, the member as authority, the recipient's account made idempotently and one TransferChecked", () => {
        const built = buildSvmWithdrawal(plan());
        const read = decodeSvmBase64(built.transaction);
        expect(read.message.version).toBe(0);
        expect(read.message.header).toEqual({ requiredSignatures: 2, readonlySigned: 1, readonlyUnsigned: 6 });
        expect(read.message.accounts).toEqual([
            RELAYER.address,
            MEMBER.address,
            associatedTokenAddress(MEMBER.address, MINT),
            associatedTokenAddress(RECIPIENT, MINT),
            RECIPIENT,
            MINT,
            SYSTEM_PROGRAM,
            TOKEN_PROGRAM,
            ASSOCIATED_TOKEN_PROGRAM,
            COMPUTE_BUDGET_PROGRAM,
        ]);
        expect(read.message.blockhash).toBe(BLOCKHASH);
        expect(read.message.lookups).toBe(0);
        const [limit, price, create, transfer] = read.message.instructions;
        expect([...(limit?.data ?? [])]).toEqual([2, WITHDRAW_COMPUTE_UNIT_LIMIT & 0xff, (WITHDRAW_COMPUTE_UNIT_LIMIT >> 8) & 0xff, 0, 0]);
        expect([...(price?.data ?? [])]).toEqual([3, ...u64(WITHDRAW_COMPUTE_UNIT_PRICE_MICROLAMPORTS)]);
        // CreateIdempotent: funding, the associated account, its wallet, the mint, the System and token programs.
        expect(create).toEqual({ programIdIndex: 8, accounts: [0, 3, 4, 5, 6, 7], data: Uint8Array.of(1) });
        // TransferChecked: source, mint, destination, authority; the amount and the decimals.
        expect(transfer).toEqual({ programIdIndex: 7, accounts: [2, 5, 3, 1], data: Uint8Array.of(12, ...u64(2_500_000n), 6) });
        expect(read.message.instructions).toHaveLength(4);
        expect(read.signatures.every((slot) => slot.every((byte) => byte === 0))).toBe(true);
        expect(built.messageHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it("refuses a recipient that is the member's wallet or the relayer", () => {
        expect(() => buildSvmWithdrawal(plan({ to: MEMBER.address }))).toThrow(/three different accounts/);
        expect(() => buildSvmWithdrawal(plan({ to: RELAYER.address }))).toThrow(/three different accounts/);
    });
});

describe("isWalletKey", () => {
    // A program's id is a key on the curve like any wallet's; only a derived address, which no key signs for, is off it.
    it("takes a key on the curve and refuses an associated token account and what is no address", () => {
        expect(isWalletKey(RECIPIENT)).toBe(true);
        expect(isWalletKey(associatedTokenAddress(MEMBER.address, MINT))).toBe(false);
        expect(isWalletKey(associatedTokenAddress(RECIPIENT, MINT))).toBe(false);
        expect(isWalletKey("0x52908400098527886E0F7030069857D2E4169EE7")).toBe(false);
        expect(isWalletKey(`${RECIPIENT}1`)).toBe(false);
    });
});

describe("signatureOf and assembleSvm", () => {
    it("takes each key's signature off its own answer and puts both in one transaction the chain verifies", () => {
        const built = buildSvmWithdrawal(plan());
        const relayer = signatureOf(signedBy(built.messageBytes, RELAYER, 0), built.messageBytes, RELAYER.address);
        const member = signatureOf(signedBy(built.messageBytes, MEMBER, 1), built.messageBytes, MEMBER.address);
        if (relayer === undefined || member === undefined) {
            throw new Error("both answers carry their signer's signature");
        }
        const sent = decodeSvmBase64(assembleSvm(built.messageBytes, [relayer, member]));
        expect(svmSignedBy(sent, RELAYER.address)).toBe(true);
        expect(svmSignedBy(sent, MEMBER.address)).toBe(true);
        expect(sent.messageBytes).toEqual(built.messageBytes);
    });

    it("takes nothing off an answer that signs another message or by another key", () => {
        const built = buildSvmWithdrawal(plan());
        const other = buildSvmWithdrawal(plan({ amount: 9_000_000n }));
        expect(signatureOf(signedBy(other.messageBytes, MEMBER, 1), built.messageBytes, MEMBER.address)).toBeUndefined();
        expect(signatureOf(signedBy(built.messageBytes, RELAYER, 1), built.messageBytes, MEMBER.address)).toBeUndefined();
        expect(signatureOf(built.transaction, built.messageBytes, MEMBER.address)).toBeUndefined();
        expect(signatureOf("not base64!", built.messageBytes, MEMBER.address)).toBeUndefined();
    });
});
