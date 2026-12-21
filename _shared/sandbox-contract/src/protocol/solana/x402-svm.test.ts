import { ed25519 } from "@noble/curves/ed25519.js";
import { SOLANA_USDC_NETWORKS, solanaUsdcNetworkOf, USDC_DECIMALS } from "../x402.js";
import {
    associatedTokenAddress,
    base58Decode,
    base58Encode,
    buildSvmTransfer,
    checkSvmPayment,
    COMPUTE_BUDGET_PROGRAM,
    COMPUTE_UNIT_LIMIT,
    computeUnitLimitFor,
    MAX_COMPUTE_UNIT_LIMIT,
    decodeSvmBase64,
    decodeSvmTransaction,
    encodeSvmMessage,
    encodeSvmTransaction,
    fromBase64,
    isSolanaAddress,
    isSolanaSignature,
    MEMO_PROGRAM,
    type SvmInstruction,
    type SvmMessage,
    type SvmPaymentExpectation,
    type SvmTransaction,
    svmMessageHash,
    svmSignedBy,
    toBase64,
    TOKEN_PROGRAM,
} from "./x402-svm.js";

// The platform signs whatever transaction it is handed once these checks pass, and a custody provider validates
// nothing. Pins that one honest payment passes and that every rewrite a compromised sandbox could try is refused.

const keyPair = () => {
    const secret = ed25519.utils.randomSecretKey();
    return { secret, address: base58Encode(ed25519.getPublicKey(secret)) };
};

const OWNER = keyPair();
const SPONSOR = keyPair();
const MERCHANT = keyPair().address;
const ATTACKER = keyPair().address;
const MAINNET = SOLANA_USDC_NETWORKS[0]!;
const MINT = MAINNET.asset;
const BLOCKHASH = base58Encode(Uint8Array.from({ length: 32 }, (_, index) => index + 1));

const plan = (over: Partial<Parameters<typeof buildSvmTransfer>[0]> = {}) => ({
    feePayer: SPONSOR.address,
    owner: OWNER.address,
    payTo: MERCHANT,
    mint: MINT,
    decimals: 6,
    amount: 100_000n,
    blockhash: BLOCKHASH,
    memo: "a1b2c3d4e5f60718293a4b5c6d7e8f90",
    ...over,
});

const expectation = (over: Partial<SvmPaymentExpectation> = {}): SvmPaymentExpectation => ({
    owner: OWNER.address,
    payTo: MERCHANT,
    mint: MINT,
    decimals: 6,
    amount: 100_000n,
    ...over,
});

const built = () => decodeSvmBase64(buildSvmTransfer(plan()).transaction);

// The honest transaction with its message rewritten, re-encoded the way a sandbox would send it.
const rewritten = (edit: (message: SvmMessage) => SvmMessage): SvmTransaction => {
    const message = edit(built().message);
    const signatures = Array.from({ length: message.header.requiredSignatures }, () => new Uint8Array(64));
    return decodeSvmTransaction(encodeSvmTransaction(signatures, encodeSvmMessage(message)));
};

const reasonOf = (transaction: SvmTransaction, over: Partial<SvmPaymentExpectation> = {}): string => {
    const checked = checkSvmPayment(transaction, expectation(over));
    return checked.ok ? "accepted" : checked.reason;
};

const u64 = (value: bigint): Uint8Array => {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, value, true);
    return out;
};
const transferData = (amount: bigint, decimals = 6): Uint8Array => Uint8Array.from([12, ...u64(amount), decimals]);

describe("base58 and addresses", () => {
    it("round-trips bytes, keeps leading zeros as ones, and refuses a character outside the alphabet", () => {
        expect(base58Encode(new Uint8Array(32))).toBe("11111111111111111111111111111111");
        expect(base58Decode("11111111111111111111111111111111")).toEqual(new Uint8Array(32));
        const bytes = Uint8Array.from([0, 0, 7, 255, 1]);
        expect(base58Decode(base58Encode(bytes))).toEqual(bytes);
        expect(base58Decode("0OIl")).toBeUndefined();
        expect(isSolanaAddress(TOKEN_PROGRAM)).toBe(true);
        expect(isSolanaAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913")).toBe(false);
        expect(isSolanaSignature(base58Encode(new Uint8Array(64).fill(9)))).toBe(true);
        expect(isSolanaSignature(TOKEN_PROGRAM)).toBe(false);
    });

    it("derives an associated token account as the chain does", () => {
        // Read off Solana devnet (2026-12-21): the USDC account BNUE4… is owned by 5pES… and is its associated one.
        expect(associatedTokenAddress("5pESZxM3GtU3msPbSQyKaP14u4tPDGdqqX5fLrTJ1jbu", solanaUsdcNetworkOf("solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1")!.asset)).toBe(
            "BNUE4UAASXqHxtKSPPU7rp53mrSi5fGukxxDtqq34rQ4",
        );
    });

    it("lists USDC on Solana mainnet and devnet by CAIP-2 id, at the six decimals the caps are written in", () => {
        expect(SOLANA_USDC_NETWORKS.map(({ network, v1Network, asset }) => [network, v1Network, asset])).toEqual([
            ["solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "solana", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"],
            ["solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "solana-devnet", "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"],
        ]);
        expect(SOLANA_USDC_NETWORKS.every((entry) => BigInt(entry.decimals) === USDC_DECIMALS)).toBe(true);
    });
});

describe("building a payment", () => {
    it("builds the reference client's four instructions, both signature slots empty, and passes the platform's check", () => {
        const transfer = buildSvmTransfer(plan());
        const transaction = decodeSvmBase64(transfer.transaction);
        expect(transaction.message.version).toBe(0);
        expect(transaction.signatures).toEqual([new Uint8Array(64), new Uint8Array(64)]);
        expect(transaction.message.accounts.slice(0, 2)).toEqual([SPONSOR.address, OWNER.address]);
        expect(transaction.message.instructions.map((instruction) => transaction.message.accounts[instruction.programIdIndex])).toEqual([
            COMPUTE_BUDGET_PROGRAM,
            COMPUTE_BUDGET_PROGRAM,
            TOKEN_PROGRAM,
            MEMO_PROGRAM,
        ]);
        expect(svmMessageHash(transaction.messageBytes)).toBe(transfer.messageHash);
        expect(checkSvmPayment(transaction, expectation())).toEqual({
            ok: true,
            facts: { feePayer: SPONSOR.address, memo: plan().memo, blockhash: BLOCKHASH, messageHash: transfer.messageHash },
        });
    });

    it("refuses to build a payment whose fee payer, payer and recipient are not three accounts", () => {
        expect(() => buildSvmTransfer(plan({ feePayer: OWNER.address }))).toThrow("three different accounts");
        expect(() => buildSvmTransfer(plan({ payTo: OWNER.address }))).toThrow("three different accounts");
        expect(() => buildSvmTransfer(plan({ memo: "" }))).toThrow("memo");
    });

    // Measured on devnet: the memo program spends about 350 units an ASCII character, 11,100 a CJK one and 17,300 an
    // emoji, so the reference client's flat 20,000 fails a long memo (x402-svm.ts `computeUnitLimitFor`).
    it("prices the compute limit from the memo: the reference's 20,000 for a short one, more for a long or wide one", () => {
        const limitOf = (memo: string): number => {
            const [limit] = buildSvmTransfer(plan({ memo })).message.instructions;
            return new DataView(limit!.data.buffer, limit!.data.byteOffset + 1, 4).getUint32(0, true);
        };
        expect(limitOf("0123456789abcdef0123456789abcdef")).toBe(COMPUTE_UNIT_LIMIT);
        // 91,860 units spent on devnet for 256 ASCII bytes.
        expect(limitOf("x".repeat(256))).toBe(3_000 + 256 * 450);
        // 32 CJK characters spent 357,022: priced at 515,000, past what one payment may use, so not built.
        expect(computeUnitLimitFor("中".repeat(24))).toBe(3_000 + 24 * 16_000);
        expect(computeUnitLimitFor("中".repeat(32))).toBeUndefined();
        expect(() => buildSvmTransfer(plan({ memo: "😀".repeat(64) }))).toThrow("more compute than one payment may use");
        // Whatever it builds, the platform's ceiling takes.
        expect(limitOf("😀".repeat(16))).toBeLessThanOrEqual(MAX_COMPUTE_UNIT_LIMIT);
    });

    it("reads back an owner's signature over exactly the message, and no other", () => {
        const transaction = built();
        const signed = decodeSvmTransaction(encodeSvmTransaction([new Uint8Array(64), ed25519.sign(transaction.messageBytes, OWNER.secret)], transaction.messageBytes));
        expect(svmSignedBy(signed, OWNER.address)).toBe(true);
        expect(svmSignedBy(signed, SPONSOR.address)).toBe(false);
        expect(svmSignedBy(transaction, OWNER.address)).toBe(false);
        const forged = decodeSvmTransaction(encodeSvmTransaction([new Uint8Array(64), ed25519.sign(transaction.messageBytes, keyPair().secret)], transaction.messageBytes));
        expect(svmSignedBy(forged, OWNER.address)).toBe(false);
    });
});

describe("decoding strictly", () => {
    it("refuses bytes after the message, a truncated message, a redundant length byte and a slot count that disagrees", () => {
        const wire = fromBase64(buildSvmTransfer(plan()).transaction);
        expect(() => decodeSvmTransaction(Uint8Array.from([...wire, 0]))).toThrow("bytes follow its message");
        expect(() => decodeSvmTransaction(wire.slice(0, wire.length - 3))).toThrow("ends early");
        expect(() => decodeSvmTransaction(Uint8Array.from([0x82, 0x00, ...wire.slice(1)]))).toThrow("redundant");
        expect(() => decodeSvmTransaction(Uint8Array.from([1, ...wire.slice(1 + 64)]))).toThrow("signature slots");
        expect(() => decodeSvmBase64("not base64!")).toThrow("base64");
        expect(toBase64(wire)).toBe(buildSvmTransfer(plan()).transaction);
    });

    it("reads a legacy message as well as a v0 one", () => {
        const legacy = rewritten((message) => ({ ...message, version: "legacy" }));
        expect(legacy.message.version).toBe("legacy");
        expect(reasonOf(legacy)).toBe("accepted");
    });
});

describe("refusing what is not the one approved payment", () => {
    const withInstructions = (edit: (instructions: SvmInstruction[]) => SvmInstruction[]) =>
        rewritten((message) => ({ ...message, instructions: edit([...message.instructions]) }));

    it("refuses an extra instruction, even a second memo", () => {
        expect(reasonOf(withInstructions((instructions) => [...instructions, instructions[3]!]))).toContain("5 instructions");
    });

    it("refuses a second transfer, appended or in the memo's place", () => {
        const second = (instructions: SvmInstruction[]): SvmInstruction => ({ ...instructions[2]!, data: transferData(5_000_000n) });
        expect(reasonOf(withInstructions((instructions) => [...instructions, second(instructions)]))).toContain("5 instructions");
        expect(reasonOf(withInstructions((instructions) => [...instructions.slice(0, 3), second(instructions)]))).toContain("fourth instruction must be a memo");
    });

    it("refuses another mint, or USDC's mint at the wrong decimals", () => {
        const fake = keyPair().address;
        const otherMint = rewritten((message) => ({ ...message, accounts: message.accounts.map((account) => (account === MINT ? fake : account)) }));
        expect(reasonOf(otherMint)).toContain("another token than this network's USDC");
        expect(reasonOf(withInstructions((instructions) => [instructions[0]!, instructions[1]!, { ...instructions[2]!, data: transferData(100_000n, 9) }, instructions[3]!]))).toContain(
            "another token",
        );
        // A transaction built honestly for another mint is refused too: the mint is the platform's, not the sandbox's.
        expect(reasonOf(decodeSvmBase64(buildSvmTransfer(plan({ mint: fake })).transaction))).toContain("another token");
    });

    it("refuses a destination that is not the approved recipient's USDC account", () => {
        expect(reasonOf(decodeSvmBase64(buildSvmTransfer(plan({ payTo: ATTACKER })).transaction))).toContain(`approved recipient ${MERCHANT}`);
        // The recipient itself, not its token account, is no destination either.
        const bare = rewritten((message) => ({ ...message, accounts: message.accounts.map((account, index) => (index === 3 ? MERCHANT : account)) }));
        expect(reasonOf(bare)).toContain("approved recipient");
    });

    it("refuses any amount but the stated one, more or less", () => {
        expect(reasonOf(decodeSvmBase64(buildSvmTransfer(plan({ amount: 100_001n })).transaction))).toContain("not the stated 100000");
        expect(reasonOf(decodeSvmBase64(buildSvmTransfer(plan({ amount: 1n })).transaction))).toContain("not the stated 100000");
    });

    it("refuses this wallet as the fee payer, in the first slot or in both", () => {
        const swapped = rewritten((message) => ({ ...message, accounts: [message.accounts[1]!, message.accounts[0]!, ...message.accounts.slice(2)] }));
        expect(reasonOf(swapped)).toContain("would be its fee payer");
    });

    it("refuses a source other than this wallet's own USDC account, and a transfer another key authorises", () => {
        const stranger = keyPair().address;
        const source = rewritten((message) => ({ ...message, accounts: message.accounts.map((account, index) => (index === 2 ? associatedTokenAddress(stranger, MINT) : account)) }));
        expect(reasonOf(source)).toContain("does not spend from this wallet's USDC account");
        expect(reasonOf(withInstructions((instructions) => [instructions[0]!, instructions[1]!, { ...instructions[2]!, accounts: [2, 4, 3, 0] }, instructions[3]!]))).toContain(
            "not authorised by this wallet",
        );
    });

    it("refuses a third signer, a transaction already signed, and accounts loaded from a lookup table", () => {
        const threeSigners = rewritten((message) => ({ ...message, header: { ...message.header, requiredSignatures: 3, readonlySigned: 2 } }));
        expect(reasonOf(threeSigners)).toContain("exactly two signatures");
        const transaction = built();
        const presigned = decodeSvmTransaction(encodeSvmTransaction([new Uint8Array(64).fill(1), new Uint8Array(64)], transaction.messageBytes));
        expect(reasonOf(presigned)).toContain("already signed");
        // A lookup table is written by hand: the encoder has no way to.
        const withLookup = Uint8Array.from([...transaction.messageBytes.slice(0, -1), 1, ...new Uint8Array(32), 1, 0, 0]);
        expect(reasonOf(decodeSvmTransaction(encodeSvmTransaction([new Uint8Array(64), new Uint8Array(64)], withLookup)))).toContain("lookup tables");
    });

    it("refuses a compute budget past the ceilings, or a budget instruction of another kind", () => {
        const limit = (units: number): SvmInstruction => {
            const data = new Uint8Array(5);
            data[0] = 2;
            new DataView(data.buffer).setUint32(1, units, true);
            return { programIdIndex: 5, accounts: [], data };
        };
        expect(reasonOf(withInstructions((instructions) => [limit(1_400_000), ...instructions.slice(1)]))).toContain("compute budget");
        expect(reasonOf(withInstructions((instructions) => [instructions[0]!, { ...instructions[1]!, data: Uint8Array.from([3, ...u64(10_000_000n)]) }, ...instructions.slice(2)]))).toContain(
            "compute budget",
        );
        // RequestHeapFrame (1) in the limit's place.
        expect(reasonOf(withInstructions((instructions) => [{ ...instructions[0]!, data: Uint8Array.from([1, 0, 0, 1, 0]) }, ...instructions.slice(1)]))).toContain(
            "SetComputeUnitLimit",
        );
    });

    it("refuses a memo that names an account or is not text, a duplicated account and a stray one", () => {
        expect(reasonOf(withInstructions((instructions) => [...instructions.slice(0, 3), { ...instructions[3]!, accounts: [1] }]))).toContain("memo");
        expect(reasonOf(withInstructions((instructions) => [...instructions.slice(0, 3), { ...instructions[3]!, data: Uint8Array.from([0xff, 0xfe]) }]))).toContain("memo");
        const duplicated = rewritten((message) => ({ ...message, accounts: message.accounts.map((account, index) => (index === 7 ? MINT : account)) }));
        expect(reasonOf(duplicated)).toContain("twice");
        const stray = rewritten((message) => ({
            ...message,
            header: { ...message.header, readonlyUnsigned: message.header.readonlyUnsigned + 1 },
            accounts: [...message.accounts, keyPair().address],
        }));
        expect(reasonOf(stray)).toContain("no instruction uses");
    });

    it("refuses a signer invoked as a program, the durable-nonce shape among them", () => {
        // AdvanceNonceAccount would need the System program first; any fifth instruction is refused by count, and a signer
        // in a program's place by position.
        expect(reasonOf(withInstructions((instructions) => [{ ...instructions[0]!, programIdIndex: 0 }, ...instructions.slice(1)]))).toContain("signer as a program");
    });
});
