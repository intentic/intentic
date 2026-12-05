import { sha256 } from "@noble/hashes/sha2.js";
import { canonicalBytes, CONSENSUS_TIER, fromBase64, HEX32, parseRef, toBase64, toHex } from "@intentic/network-protocol";
import { z } from "zod";

/* THE NAMES AND ENCODINGS every ledger shape is built from: the protocol id, the three kinds of identifier (a ledger, an
   account, an entry), and the hybrid signature and key shapes, held to their exact lengths so a signature or key of any
   other suite is refused before anyone tries to verify it (P6). Canonical JSON is network-protocol's (RFC 8785), the
   bytes every hash and signature here is over. */

// The protocol id is also the tier marker: what a record carries as `additionalType` to belong to the consensus tier.
// network-protocol defines the marker, since it refuses to seal such a record or erase its entry.
export const LEDGER_PROTOCOL = CONSENSUS_TIER;
export { CONSENSUS_TIER };

export const Hex32Schema = z.string().regex(HEX32, "64 lowercase hex characters (32 bytes)");

const BASE64URL = /^[A-Za-z0-9_-]*$/u;

// Unpadded base64url, the s2s/2 spelling of keys and signatures (`@intentic/sandbox-contract/s2s`).
export const toBase64Url = (bytes: Uint8Array): string => toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
// The bytes of the one spelling toBase64Url gives them, or undefined.
export const fromBase64Url = (text: string): Uint8Array | undefined => {
    if (!BASE64URL.test(text) || text.length % 4 === 1) {
        return undefined;
    }
    const padded = text.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (text.length % 4)) % 4);
    const bytes = fromBase64(padded);
    return bytes !== undefined && toBase64Url(bytes) === text ? bytes : undefined;
};

// The unpadded base64url length of n bytes.
export const base64UrlLength = (bytes: number): number => Math.ceil((bytes * 4) / 3);
const Base64UrlOf = (bytes: number, what: string) =>
    z
        .string()
        .length(base64UrlLength(bytes), `${what}: ${bytes} bytes as unpadded base64url`)
        .refine((text) => fromBase64Url(text)?.length === bytes, { message: `${what}: ${bytes} bytes as unpadded base64url` });

// docs/architecture/cryptography.md: hsig/1 is Ed25519 then ML-DSA-87, hsig-root/1 Ed25519 then SLH-DSA-SHA2-256s.
export const HSIG_PUBLIC_BYTES = 32 + 2592;
export const HSIG_SIG_BYTES = 64 + 4627;
export const HSIG_ROOT_PUBLIC_BYTES = 32 + 64;
export const HSIG_ROOT_SIG_BYTES = 64 + 29_792;

// An hsig/1 signature, as s2s/2 writes it. Nothing else is a signature here: a classical or a lone post-quantum one fails
// on its length.
export const HsigSigSchema = z.strictObject({ hsig: Base64UrlOf(HSIG_SIG_BYTES, "an hsig/1 signature") });
export type HsigSig = z.infer<typeof HsigSigSchema>;
export const HsigPublicKeySchema = z.strictObject({ hsig: Base64UrlOf(HSIG_PUBLIC_BYTES, "an hsig/1 public key") });
export type HsigPublicKey = z.infer<typeof HsigPublicKeySchema>;
export const HsigRootSigSchema = z.strictObject({ hsigRoot: Base64UrlOf(HSIG_ROOT_SIG_BYTES, "an hsig-root/1 signature") });
export type HsigRootSig = z.infer<typeof HsigRootSigSchema>;

// A ledger is named by its genesis document: `ni:///sha-256;<base64url>` of the document's canonical JSON (RFC 6920), so
// two ledgers never share a name and an entry for one is never valid in a fork.
export const LEDGER_ID = /^ni:\/\/\/sha-256;[A-Za-z0-9_-]{43}$/u;
export const LedgerIdSchema = z.string().regex(LEDGER_ID, "a ledger id: ni:///sha-256; and the genesis document's hash");
export const niOf = (digest: Uint8Array): string => `ni:///sha-256;${toBase64Url(digest)}`;
export const ledgerIdOf = <T>(genesis: T): string => niOf(sha256(canonicalBytes(genesis)));
// The 32 bytes an ni: name holds, hex, or undefined.
export const niDigest = (uri: string): string | undefined => {
    const match = /^ni:\/\/\/sha-256;([A-Za-z0-9_-]{43})$/u.exec(uri);
    const bytes = match?.[1] === undefined ? undefined : fromBase64Url(match[1]);
    return bytes?.length === 32 ? toHex(bytes) : undefined;
};

/* Accounts, of two kinds:
   - a LOG account, `inp://<address>`: an author whose consensus-tier entries are records in its own intentic-network/2
     log (a witness, a verifier, a registry);
   - a PERSONHOOD account, `ph:<hex>`: a personhood key, SHA-256 of its raw hsig/1 public key, whose entries are a key
     chain signed entry by entry, bound to no address, so nothing ties it to a domain. Shares are issued to these, and
     ballots are cast by them. */
export const PERSONHOOD = /^ph:[0-9a-f]{64}$/u;
export const PersonhoodAccountSchema = z.string().regex(PERSONHOOD, "a personhood account: ph: and 64 hex");
export const LogAccountSchema = z
    .string()
    .max(300)
    .refine((uri) => uri.startsWith("inp://") && parseRef(uri)?.kind === "author", { message: "a log account: inp://<address>" });
export const AccountSchema = z.union([PersonhoodAccountSchema, LogAccountSchema]);
export type Account = z.infer<typeof AccountSchema>;
export const isPersonhood = (account: string): boolean => PERSONHOOD.test(account);
// Remembered for the keys seen last: every key-chain entry is checked against its account, and a key's 2.6 KB hash
// would otherwise be most of what checking an entry costs.
const ACCOUNTS_KEPT = 4096;
const accounts = new Map<string, string | undefined>();
export const personhoodAccountOf = (publicKey: HsigPublicKey): string | undefined => {
    if (accounts.has(publicKey.hsig)) {
        return accounts.get(publicKey.hsig);
    }
    const bytes = fromBase64Url(publicKey.hsig);
    const account = bytes?.length === HSIG_PUBLIC_BYTES ? `ph:${toHex(sha256(bytes))}` : undefined;
    if (accounts.size >= ACCOUNTS_KEPT) {
        accounts.clear();
    }
    accounts.set(publicKey.hsig, account);
    return account;
};

// An account written where schema.org writes a link: `{ "@id": <account> }`.
export const AccountRefSchema = z.strictObject({ "@id": AccountSchema });
export const LogAccountRefSchema = z.strictObject({ "@id": LogAccountSchema });
export const PersonhoodAccountRefSchema = z.strictObject({ "@id": PersonhoodAccountSchema });

// An epoch number, and an amount: integer micro-FairShares (uFAIRS), at least one, below 2^53.
export const EpochSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const MicroSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const CountSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
// A total that may pass 2^53 (supply, issued, decayed, destroyed): a decimal string of a non-negative integer.
export const BigTotalSchema = z.string().regex(/^(?:0|[1-9]\d{0,38})$/u, "a non-negative integer as a decimal string");

// What a hash is over: canonical JSON, SHA-256, lowercase hex.
export const hashOf = <T>(value: T): string => toHex(sha256(canonicalBytes(value)));
