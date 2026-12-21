// allow(crypto-primitives): a Solana address is an Ed25519 public key and a transaction's signature an Ed25519 one, by the chain's design
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/* x402's `exact` SCHEME ON SOLANA (2026-12-21), written to coinbase/x402 specs/schemes/exact/scheme_exact_svm.md and
 * its reference client (@x402/svm ExactSvmScheme). The client pays by a versioned transaction of four instructions:
 * SetComputeUnitLimit, SetComputeUnitPrice, one SPL `TransferChecked` of the mint from the payer's associated token
 * account to the recipient's, and a Memo holding the seller's `extra.memo` or 16 random bytes in hex (which keeps two
 * equal payments apart). Its fee payer is the sponsor named by `extra.feePayer`, who signs last and settles it; the
 * client signs first and sends the transaction, base64, as the payload.
 *
 * Here the daemon builds the transaction unsigned and the platform signs it with the owner's key. A custody provider
 * signs whatever it is handed (CDP: "the API will not validate the transaction"), so before signing the platform reads
 * every byte back (`checkSvmPayment`): exactly those four instructions, the network's USDC, this wallet's account as the
 * source and this wallet as the authority, the approved recipient's account as the destination, the stated amount, and
 * a fee payer that is not this wallet. Nothing is looked up: no address lookup tables, no durable nonce (it would need
 * a System instruction), so the transaction can land only within its blockhash's lifetime.
 *
 * Plain code on @noble, no Solana SDK: base58, the compact-u16 lengths, the message layout and one program-derived
 * address are all the scheme needs, as wallet-cdp.ts writes its own RLP. */

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const DIGIT = new Map([...ALPHABET].map((char, index) => [char, BigInt(index)]));

export const base58Encode = (bytes: Uint8Array): string => {
    let zeros = 0;
    while (zeros < bytes.length && bytes[zeros] === 0) {
        zeros += 1;
    }
    let value = 0n;
    for (const byte of bytes) {
        value = value * 256n + BigInt(byte);
    }
    let digits = "";
    while (value > 0n) {
        digits = ALPHABET.charAt(Number(value % 58n)) + digits;
        value /= 58n;
    }
    return "1".repeat(zeros) + digits;
};

// The bytes a base58 string spells, or undefined where it holds a character outside the alphabet.
export const base58Decode = (text: string): Uint8Array | undefined => {
    let zeros = 0;
    while (zeros < text.length && text[zeros] === "1") {
        zeros += 1;
    }
    let value = 0n;
    for (const char of text) {
        const digit = DIGIT.get(char);
        if (digit === undefined) {
            return undefined;
        }
        value = value * 58n + digit;
    }
    const body: number[] = [];
    while (value > 0n) {
        body.unshift(Number(value % 256n));
        value /= 256n;
    }
    return Uint8Array.from([...Array.from({ length: zeros }, () => 0), ...body]);
};

const bytesOf = (text: string, length: number, what: string): Uint8Array => {
    const bytes = base58Decode(text);
    if (bytes?.length !== length) {
        throw new Error(`${what} is not base58 of ${length} bytes: ${text.slice(0, 100)}`);
    }
    return bytes;
};

// Whether `text` is a Solana address (32 bytes) or signature (64 bytes) in base58.
export const isSolanaAddress = (text: string): boolean => text.length <= 44 && base58Decode(text)?.length === 32;
export const isSolanaSignature = (text: string): boolean => text.length <= 88 && base58Decode(text)?.length === 64;

/* The programs the scheme uses, the same on every cluster. USDC is an SPL Token mint (not Token-2022) on both. */
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

// The reference client's compute budget (20,000 units at 1 microlamport each), and the ceilings the spec's Sponsor
// Acceptance Policy gives: at most 400,000 units, at most 5 lamports a unit on the facilitator's static path. The fee
// is the sponsor's, never this wallet's; the ceilings keep a transaction the platform signs one a sponsor accepts.
export const COMPUTE_UNIT_LIMIT = 20_000;
export const COMPUTE_UNIT_PRICE_MICROLAMPORTS = 1n;
export const MAX_COMPUTE_UNIT_LIMIT = 400_000;
export const MAX_COMPUTE_UNIT_PRICE_MICROLAMPORTS = 5_000_000n;
export const MAX_MEMO_BYTES = 256;

/* WHAT A MEMO COSTS (2026-12-21, measured by simulating payments on devnet). The memo program's compute grows with the
 * memo and with how wide its characters are: about 350 units an ASCII character (12,775 for 32, 91,455 for 256), 520
 * a two-byte one, 11,100 a three-byte one (CJK) and 17,300 a four-byte one (an emoji), over a base near 1,800 for the
 * rest of the payment. The reference client's flat 20,000 fails a seller's memo past about 50 ASCII bytes, so the
 * limit is priced from the memo with a margin, never under 20,000; a memo priced past the scheme's 400,000 is not
 * paid. */
const MEMO_UNITS_BY_WIDTH = [450, 700, 16_000, 24_000] as const;
const PAYMENT_BASE_UNITS = 3_000;

/** The compute-unit limit a payment carrying this memo needs, or undefined where it needs more than one may use. */
export const computeUnitLimitFor = (memo: string): number | undefined => {
    let units = PAYMENT_BASE_UNITS;
    for (const char of memo) {
        units += MEMO_UNITS_BY_WIDTH[utf8ToBytes(char).length - 1] ?? MEMO_UNITS_BY_WIDTH[3];
    }
    const limit = Math.max(COMPUTE_UNIT_LIMIT, units);
    return limit <= MAX_COMPUTE_UNIT_LIMIT ? limit : undefined;
};

export const SET_COMPUTE_UNIT_LIMIT = 2;
export const SET_COMPUTE_UNIT_PRICE = 3;
export const TRANSFER_CHECKED = 12;

/* AN ASSOCIATED TOKEN ACCOUNT: the program-derived address of (owner, token program, mint) under the associated-token
 * program, the first bump from 255 down whose SHA-256 is not a point on the Ed25519 curve (so no key can sign for it). */
export const onCurve = (bytes: Uint8Array): boolean => {
    try {
        ed25519.Point.fromBytes(bytes, true);
        return true;
    } catch {
        // allow(silent-catch): not decoding as a point is the answer, off the curve
        return false;
    }
};

const PDA_MARKER = utf8ToBytes("ProgramDerivedAddress");

export const concat = (parts: readonly Uint8Array[]): Uint8Array => {
    const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
};

export const associatedTokenAddress = (owner: string, mint: string, tokenProgram = TOKEN_PROGRAM): string => {
    const seeds = [bytesOf(owner, 32, "the owner"), bytesOf(tokenProgram, 32, "the token program"), bytesOf(mint, 32, "the mint")];
    const program = bytesOf(ASSOCIATED_TOKEN_PROGRAM, 32, "the associated-token program");
    for (let bump = 255; bump >= 0; bump -= 1) {
        const candidate = sha256(concat([...seeds, Uint8Array.of(bump), program, PDA_MARKER]));
        if (!onCurve(candidate)) {
            return base58Encode(candidate);
        }
    }
    throw new Error(`no associated token account exists for ${owner} and ${mint}`);
};

/* THE WIRE: a transaction is its signatures (a compact-u16 count, 64 bytes each) and its message; a v0 message is the
 * byte 0x80, the three-byte header (signatures required, read-only signers, read-only others), the account keys, the
 * recent blockhash, the instructions (program index, account indexes, data) and the address-table lookups. A legacy
 * message is the same without the version byte and the lookups. */

export class SvmDecodeError extends Error {
    constructor(message: string) {
        super(`not a Solana transaction this wallet reads: ${message}`);
        this.name = "SvmDecodeError";
    }
}

const shortvec = (value: number): number[] => {
    const out: number[] = [];
    let rest = value;
    for (;;) {
        const low = rest & 0x7f;
        rest >>= 7;
        if (rest === 0) {
            out.push(low);
            return out;
        }
        out.push(low | 0x80);
    }
};

class Reader {
    private at = 0;
    constructor(private readonly bytes: Uint8Array) {}
    byte(): number {
        const value = this.bytes[this.at];
        if (value === undefined) {
            throw new SvmDecodeError("it ends early");
        }
        this.at += 1;
        return value;
    }
    take(length: number): Uint8Array {
        if (this.at + length > this.bytes.length) {
            throw new SvmDecodeError("it ends early");
        }
        const out = this.bytes.slice(this.at, this.at + length);
        this.at += length;
        return out;
    }
    // Solana's compact-u16: up to three bytes, seven bits each, no redundant trailing zero byte, at most 0xffff.
    shortvec(): number {
        let value = 0;
        for (let index = 0; index < 3; index += 1) {
            const byte = this.byte();
            value |= (byte & 0x7f) << (7 * index);
            if ((byte & 0x80) === 0) {
                if (index > 0 && byte === 0) {
                    throw new SvmDecodeError("a length is spelled with a redundant byte");
                }
                if (value > 0xffff) {
                    throw new SvmDecodeError("a length is over 0xffff");
                }
                return value;
            }
        }
        throw new SvmDecodeError("a length runs past three bytes");
    }
    rest(): Uint8Array {
        return this.take(this.bytes.length - this.at);
    }
    done(): boolean {
        return this.at === this.bytes.length;
    }
}

export interface SvmInstruction {
    readonly programIdIndex: number;
    readonly accounts: readonly number[];
    readonly data: Uint8Array;
}

export interface SvmMessage {
    readonly version: "legacy" | 0;
    readonly header: { readonly requiredSignatures: number; readonly readonlySigned: number; readonly readonlyUnsigned: number };
    // Base58, in the message's order: the fee payer first, then the other signers, then the rest.
    readonly accounts: readonly string[];
    readonly blockhash: string;
    readonly instructions: readonly SvmInstruction[];
    // How many address-table lookups a v0 message carries (their accounts are not in `accounts`).
    readonly lookups: number;
}

export interface SvmTransaction {
    // 64 bytes each, in signer order; all zeros where that signer has not signed yet.
    readonly signatures: readonly Uint8Array[];
    readonly message: SvmMessage;
    // The message exactly as it travels: what every signature covers and what a payment is keyed by.
    readonly messageBytes: Uint8Array;
}

const readMessage = (reader: Reader): SvmMessage => {
    const first = reader.byte();
    const version = (first & 0x80) === 0 ? "legacy" : first & 0x7f;
    if (version !== "legacy" && version !== 0) {
        throw new SvmDecodeError(`message version ${version} is unknown`);
    }
    const header = {
        requiredSignatures: version === "legacy" ? first : reader.byte(),
        readonlySigned: reader.byte(),
        readonlyUnsigned: reader.byte(),
    };
    const accounts = Array.from({ length: reader.shortvec() }, () => base58Encode(reader.take(32)));
    const blockhash = base58Encode(reader.take(32));
    const instructions = Array.from({ length: reader.shortvec() }, (): SvmInstruction => {
        const programIdIndex = reader.byte();
        const indexes = [...reader.take(reader.shortvec())];
        return { programIdIndex, accounts: indexes, data: reader.take(reader.shortvec()) };
    });
    let lookups = 0;
    if (version === 0) {
        lookups = reader.shortvec();
        for (let index = 0; index < lookups; index += 1) {
            reader.take(32);
            reader.take(reader.shortvec());
            reader.take(reader.shortvec());
        }
    }
    if (header.readonlySigned >= header.requiredSignatures && header.requiredSignatures > 0) {
        throw new SvmDecodeError("its header leaves no writable signer to pay the fee");
    }
    if (header.requiredSignatures + header.readonlyUnsigned > accounts.length) {
        throw new SvmDecodeError("its header counts more accounts than it lists");
    }
    return { version, header, accounts, blockhash, instructions, lookups };
};

// The message bytes of a wire transaction, whatever it holds: what a signature covers, read off any transaction.
export const wireMessageBytes = (wire: Uint8Array): Uint8Array => {
    const reader = new Reader(wire);
    reader.take(reader.shortvec() * 64);
    return reader.rest();
};

export const decodeSvmTransaction = (wire: Uint8Array): SvmTransaction => {
    const reader = new Reader(wire);
    const signatures = Array.from({ length: reader.shortvec() }, () => reader.take(64));
    const messageBytes = wireMessageBytes(wire);
    const messageReader = new Reader(messageBytes);
    const message = readMessage(messageReader);
    if (!messageReader.done()) {
        throw new SvmDecodeError("bytes follow its message");
    }
    if (signatures.length !== message.header.requiredSignatures) {
        throw new SvmDecodeError(`it carries ${signatures.length} signature slots for ${message.header.requiredSignatures} signers`);
    }
    return { signatures, message, messageBytes };
};

// Base64 both ways without Node's Buffer, so a browser bundle could read a payment too.
export const fromBase64 = (base64: string): Uint8Array => {
    try {
        return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    } catch {
        throw new SvmDecodeError("it is not base64");
    }
};
export const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));

export const decodeSvmBase64 = (base64: string): SvmTransaction => decodeSvmTransaction(fromBase64(base64));

export const encodeSvmMessage = (message: SvmMessage): Uint8Array => {
    if (message.lookups !== 0) {
        throw new Error("this encoder writes no address-table lookups");
    }
    const { requiredSignatures, readonlySigned, readonlyUnsigned } = message.header;
    return concat([
        Uint8Array.from(message.version === 0 ? [0x80, requiredSignatures, readonlySigned, readonlyUnsigned] : [requiredSignatures, readonlySigned, readonlyUnsigned]),
        Uint8Array.from(shortvec(message.accounts.length)),
        ...message.accounts.map((account) => bytesOf(account, 32, "an account")),
        bytesOf(message.blockhash, 32, "the blockhash"),
        Uint8Array.from(shortvec(message.instructions.length)),
        ...message.instructions.flatMap((instruction) => [
            Uint8Array.from([instruction.programIdIndex, ...shortvec(instruction.accounts.length), ...instruction.accounts, ...shortvec(instruction.data.length)]),
            instruction.data,
        ]),
        Uint8Array.from(message.version === 0 ? shortvec(0) : []),
    ]);
};

export const encodeSvmTransaction = (signatures: readonly Uint8Array[], messageBytes: Uint8Array): Uint8Array =>
    concat([Uint8Array.from(shortvec(signatures.length)), ...signatures, messageBytes]);

export const svmMessageHash = (messageBytes: Uint8Array): string => bytesToHex(sha256(messageBytes));

export const u32le = (value: number): Uint8Array => {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value, true);
    return out;
};
export const u64le = (value: bigint): Uint8Array => {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, value, true);
    return out;
};
const readU32 = (data: Uint8Array, at: number): number => new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(at, true);
const readU64 = (data: Uint8Array, at: number): bigint => new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(at, true);

/* BUILDING ONE PAYMENT, as the reference client does: a v0 message, compute budget first, then the transfer and the memo.
 * Accounts in the order the runtime reads them: writable signers (the fee payer), read-only signers (this wallet, the
 * transfer's authority), writable others (the two token accounts), read-only others (the mint and the three programs). */
export interface SvmTransferPlan {
    readonly feePayer: string;
    readonly owner: string;
    readonly payTo: string;
    readonly mint: string;
    readonly decimals: number;
    readonly amount: bigint;
    readonly blockhash: string;
    // The seller's `extra.memo`, or the random nonce the client makes when there is none.
    readonly memo: string;
    readonly computeUnitLimit?: number;
    readonly computeUnitPriceMicrolamports?: bigint;
}

export interface BuiltSvmTransfer {
    readonly message: SvmMessage;
    // What each signer signs.
    readonly messageBytes: Uint8Array;
    // Base64 of the wire transaction, both signature slots empty.
    readonly transaction: string;
    readonly messageHash: string;
}

export const buildSvmTransfer = (plan: SvmTransferPlan): BuiltSvmTransfer => {
    const memo = utf8ToBytes(plan.memo);
    if (memo.length === 0 || memo.length > MAX_MEMO_BYTES) {
        throw new Error(`a memo is 1 to ${MAX_MEMO_BYTES} bytes`);
    }
    const computeUnitLimit = plan.computeUnitLimit ?? computeUnitLimitFor(plan.memo);
    if (computeUnitLimit === undefined) {
        throw new Error(`the memo would cost more compute than one payment may use (${MAX_COMPUTE_UNIT_LIMIT} units)`);
    }
    const accounts = [
        plan.feePayer,
        plan.owner,
        associatedTokenAddress(plan.owner, plan.mint),
        associatedTokenAddress(plan.payTo, plan.mint),
        plan.mint,
        COMPUTE_BUDGET_PROGRAM,
        TOKEN_PROGRAM,
        MEMO_PROGRAM,
    ];
    if (new Set(accounts).size !== accounts.length) {
        throw new Error("the fee payer, this wallet and the recipient must be three different accounts");
    }
    const message: SvmMessage = {
        version: 0,
        header: { requiredSignatures: 2, readonlySigned: 1, readonlyUnsigned: 4 },
        accounts,
        blockhash: plan.blockhash,
        instructions: [
            { programIdIndex: 5, accounts: [], data: concat([Uint8Array.of(SET_COMPUTE_UNIT_LIMIT), u32le(computeUnitLimit)]) },
            { programIdIndex: 5, accounts: [], data: concat([Uint8Array.of(SET_COMPUTE_UNIT_PRICE), u64le(plan.computeUnitPriceMicrolamports ?? COMPUTE_UNIT_PRICE_MICROLAMPORTS)]) },
            { programIdIndex: 6, accounts: [2, 4, 3, 1], data: concat([Uint8Array.of(TRANSFER_CHECKED), u64le(plan.amount), Uint8Array.of(plan.decimals)]) },
            { programIdIndex: 7, accounts: [], data: memo },
        ],
        lookups: 0,
    };
    const messageBytes = encodeSvmMessage(message);
    const wire = encodeSvmTransaction([new Uint8Array(64), new Uint8Array(64)], messageBytes);
    return { message, messageBytes, transaction: toBase64(wire), messageHash: svmMessageHash(messageBytes) };
};

// The reference client's memo when the seller names none: 16 random bytes, hex.
export const randomMemo = (): string => bytesToHex(crypto.getRandomValues(new Uint8Array(16)));

/* WHAT THE PLATFORM SIGNS, read back from the bytes (2026-12-21). Every field is compared with the platform's own table
 * and the approved subject, never with what the sandbox says the transaction is. */
export interface SvmPaymentExpectation {
    // This wallet: the only signer the platform answers for.
    readonly owner: string;
    // The recipient the payment was approved to; the transfer must reach its associated token account.
    readonly payTo: string;
    // The network's USDC and its decimals, from the platform's table.
    readonly mint: string;
    readonly decimals: number;
    // The stated price, atomic units: exactly this moves, no more and no less.
    readonly amount: bigint;
}

export interface SvmPaymentFacts {
    readonly feePayer: string;
    readonly memo: string;
    readonly blockhash: string;
    readonly messageHash: string;
}

export type SvmPaymentCheck = { readonly ok: true; readonly facts: SvmPaymentFacts } | { readonly ok: false; readonly reason: string };

const isZero = (bytes: Uint8Array): boolean => bytes.every((byte) => byte === 0);

const UTF8 = new TextDecoder("utf-8", { fatal: true });
const memoText = (data: Uint8Array): string | undefined => {
    try {
        return UTF8.decode(data);
    } catch {
        // allow(silent-catch): bytes that are not UTF-8 are no memo the scheme allows
        return undefined;
    }
};

// Why a part of a transaction is not as a payment has it; undefined where it is.
type Refusal = string | undefined;

// The frame: every account in plain sight, two signers (the sponsor as fee payer, then this wallet, read-only), nobody's
// signature yet, each account once.
const frameRefusal = (transaction: SvmTransaction, owner: string): Refusal => {
    const { accounts, header, lookups } = transaction.message;
    if (lookups !== 0) {
        return "it loads accounts from address lookup tables, which would hide what it touches";
    }
    if (header.requiredSignatures !== 2 || header.readonlySigned !== 1) {
        return "it must need exactly two signatures, the sponsor's as fee payer and this wallet's, read-only";
    }
    if (!transaction.signatures.every(isZero)) {
        return "it arrives already signed; the platform signs only a transaction nobody has signed yet";
    }
    if (new Set(accounts).size !== accounts.length) {
        return "it names an account twice";
    }
    if (accounts[0] === owner) {
        return "this wallet would be its fee payer; the endpoint's sponsor pays the fee and signs last";
    }
    return accounts[0] === undefined || accounts[1] !== owner ? "this wallet is not its second signer" : undefined;
};

// Exactly four instructions, none invoking a signer as a program or naming an account the message does not list.
const instructionsRefusal = ({ accounts, header, instructions }: SvmMessage): Refusal => {
    if (instructions.length !== 4) {
        return `it holds ${instructions.length} instructions; a payment is exactly four: compute unit limit, compute unit price, one TransferChecked, a memo`;
    }
    const stray = instructions.some((instruction) => instruction.programIdIndex < header.requiredSignatures || instruction.accounts.some((index) => index >= accounts.length));
    return stray ? "an instruction invokes a signer as a program or names an account the message does not list" : undefined;
};

// The compute budget: a limit, then a price, within the ceilings a sponsor accepts.
const budgetRefusal = ({ accounts, instructions }: SvmMessage): Refusal => {
    const [limit, price] = instructions;
    const budget = (instruction: SvmInstruction | undefined, kind: number, length: number): instruction is SvmInstruction =>
        instruction !== undefined &&
        accounts[instruction.programIdIndex] === COMPUTE_BUDGET_PROGRAM &&
        instruction.accounts.length === 0 &&
        instruction.data.length === length &&
        instruction.data[0] === kind;
    if (!budget(limit, SET_COMPUTE_UNIT_LIMIT, 5) || !budget(price, SET_COMPUTE_UNIT_PRICE, 9)) {
        return "its first two instructions must be SetComputeUnitLimit and SetComputeUnitPrice";
    }
    const units = readU32(limit.data, 1);
    return units === 0 || units > MAX_COMPUTE_UNIT_LIMIT || readU64(price.data, 1) > MAX_COMPUTE_UNIT_PRICE_MICROLAMPORTS
        ? `its compute budget is outside 1 to ${MAX_COMPUTE_UNIT_LIMIT} units at up to ${MAX_COMPUTE_UNIT_PRICE_MICROLAMPORTS} microlamports a unit`
        : undefined;
};

// The one transfer: this network's USDC, from this wallet's token account under its authority, to the approved
// recipient's, exactly the stated amount.
const transferRefusal = ({ accounts, header, instructions }: SvmMessage, expected: SvmPaymentExpectation): Refusal => {
    const transfer = instructions[2];
    if (transfer === undefined || accounts[transfer.programIdIndex] !== TOKEN_PROGRAM || transfer.data.length !== 10 || transfer.data[0] !== TRANSFER_CHECKED || transfer.accounts.length !== 4) {
        return "its third instruction must be one SPL Token TransferChecked";
    }
    const [sourceIndex = 0, mintIndex = 0, destinationIndex = 0, authorityIndex = 0] = transfer.accounts;
    if (accounts[mintIndex] !== expected.mint || transfer.data[9] !== expected.decimals) {
        return `it moves another token than this network's USDC (${expected.mint})`;
    }
    if (authorityIndex !== 1) {
        return "its transfer is not authorised by this wallet";
    }
    if (accounts[sourceIndex] !== associatedTokenAddress(expected.owner, expected.mint)) {
        return "it does not spend from this wallet's USDC account";
    }
    if (accounts[destinationIndex] !== associatedTokenAddress(expected.payTo, expected.mint)) {
        return `it does not pay the USDC account of the approved recipient ${expected.payTo}`;
    }
    const writable = (index: number): boolean => index >= header.requiredSignatures && index < accounts.length - header.readonlyUnsigned;
    if (!writable(sourceIndex) || !writable(destinationIndex)) {
        return "its transfer's token accounts must be writable and must not sign";
    }
    const amount = readU64(transfer.data, 1);
    return amount === expected.amount ? undefined : `it moves ${amount} atomic units, not the stated ${expected.amount}`;
};

// The memo's words: 1 to 256 bytes of text naming no account, or undefined where the fourth instruction is no such memo.
const memoOf = ({ accounts, instructions }: SvmMessage): string | undefined => {
    const memo = instructions[3];
    const plain = memo !== undefined && accounts[memo.programIdIndex] === MEMO_PROGRAM && memo.accounts.length === 0;
    return plain && memo.data.length > 0 && memo.data.length <= MAX_MEMO_BYTES ? memoText(memo.data) : undefined;
};

// Every listed account is used: the fee payer, or a program or an account an instruction names.
const strayRefusal = ({ accounts, instructions }: SvmMessage): Refusal => {
    const used = new Set([0, ...instructions.flatMap((instruction) => [instruction.programIdIndex, ...instruction.accounts])]);
    return used.size === accounts.length ? undefined : "it lists accounts no instruction uses";
};

// Why this transaction is not the one payment the owner's policy releases, or its facts where it is. Each part is
// checked in the order a reader would, and the first that is wrong is the reason.
export const checkSvmPayment = (transaction: SvmTransaction, expected: SvmPaymentExpectation): SvmPaymentCheck => {
    const { message } = transaction;
    const memo = memoOf(message);
    const reason =
        frameRefusal(transaction, expected.owner) ??
        instructionsRefusal(message) ??
        budgetRefusal(message) ??
        transferRefusal(message, expected) ??
        (memo === undefined ? `its fourth instruction must be a memo of 1 to ${MAX_MEMO_BYTES} bytes of text that names no account` : undefined) ??
        strayRefusal(message);
    const [feePayer] = message.accounts;
    if (reason !== undefined || feePayer === undefined || memo === undefined) {
        return { ok: false, reason: reason ?? "it has no fee payer" };
    }
    return { ok: true, facts: { feePayer, memo, blockhash: message.blockhash, messageHash: svmMessageHash(transaction.messageBytes) } };
};

// Whether `signer` signed this transaction's message: its slot holds a valid Ed25519 signature by that key.
export const svmSignedBy = (transaction: SvmTransaction, signer: string): boolean => {
    const index = transaction.message.accounts.indexOf(signer);
    const signature = index < 0 || index >= transaction.message.header.requiredSignatures ? undefined : transaction.signatures[index];
    if (signature === undefined || isZero(signature)) {
        return false;
    }
    try {
        return ed25519.verify(signature, transaction.messageBytes, bytesOf(signer, 32, "the signer"));
    } catch {
        // allow(silent-catch): a signature or key the curve cannot read verifies nothing
        return false;
    }
};

// Whether `base64` is the transaction `messageBytes` is the message of, signed by `signer`: what the platform holds a
// custody provider's answer to, and the sandbox the platform's, before either passes it on. False for anything that
// does not decode.
export const isSignedAs = (base64: string, messageBytes: Uint8Array, signer: string): boolean => {
    let signed: SvmTransaction;
    try {
        signed = decodeSvmBase64(base64);
    } catch (error) {
        if (error instanceof SvmDecodeError) {
            return false;
        }
        throw error;
    }
    const sameMessage = signed.messageBytes.length === messageBytes.length && signed.messageBytes.every((byte, index) => byte === messageBytes[index]);
    return sameMessage && svmSignedBy(signed, signer);
};
