import { sha256 } from "@noble/hashes/sha2.js";
import { z } from "zod";
import { canonicalBytes, concatBytes, fromBase64Url, type Json, utf8 } from "./bytes.js";

/* WHO SIGNS, AND THE BYTES THEY SIGN (intentic-network/4). An author is named by what started it, never by a host or by
   one key: its author id is `ia` and the lowercase base32 of SHA-256 over a label and the canonical JSON of its
   inception statement, the statement its first device key signed (keys/key-statement.ts). A host or a domain only says
   where an author's data can be fetched.

   A key id is `ik` and the lowercase base32 of SHA-256 over a label, the suite's name and the raw public key. Both are
   54 characters of a-z and 2-7, so they fit a URI authority and a DNS label (`inp://<author id>`), and the two
   prefixes keep an author from ever being read as a key.

   Every signature in intentic-network/4 is the one a sandbox already makes for an extension, `api.identity.sign(purpose,
   payload)`: hsig/1 (Ed25519 and ML-DSA-87) under the suite domain `s2s/2:ext`, over `ext:intentic.network/<purpose>\n`
   followed by the payload's canonical JSON (`@intentic/sandbox-contract/s2s` extension-sign.ts). This package spells
   those bytes; it never holds a key nor runs a curve. A host hands in a `SuiteVerifier` (the suite's verify, over raw
   bytes) and, to write, a `PayloadSigner`. */

export const NETWORK_PROTOCOL = "intentic-network/4";
// The extension id every intentic-network/4 signature names in its domain.
export const NETWORK_EXTENSION = "intentic.network";
// The hsig suite domain an extension's signature is made under, and the one an s2s key-set vouch is made under.
export const EXTENSION_SUITE_DOMAIN = "s2s/2:ext";
export const VOUCH_SUITE_DOMAIN = "s2s/2:identity-prev";

// What each signed payload is for: the purpose in `ext:intentic.network/<purpose>`.
export const SIGN_PURPOSES = {
    envelope: "envelope",
    keySet: "key-set",
    keyAccept: "key-accept",
    request: "request",
    catalog: "catalog",
    label: "label",
} as const;
export type SignPurpose = (typeof SIGN_PURPOSES)[keyof typeof SIGN_PURPOSES];

// Raw sizes, from the suites (docs/architecture/cryptography.md).
export const HSIG_PUBLIC_BYTES = 2624;
export const HSIG_SIG_BYTES = 4691;
export const HSIG_ROOT_PUBLIC_BYTES = 96;
export const HSIG_ROOT_SIG_BYTES = 29_856;
export const HKEM_PUBLIC_BYTES = 1600;

export const KEY_ID = /^ik[a-z2-7]{52}$/u;
export const KeyIdSchema = z.string().regex(KEY_ID, "a key id is ik and 52 base32 characters");
// An author id is the hash of its inception statement, under a prefix of its own.
export const AUTHOR_ID = /^ia[a-z2-7]{52}$/u;
export const AuthorIdSchema = z.string().regex(AUTHOR_ID, "an author id is ia and 52 base32 characters");

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
// RFC 4648 base32 in lowercase without padding, the alphabet s2s fingerprints use.
export const toBase32 = (bytes: Uint8Array): string => {
    let out = "";
    let buffer = 0;
    let bits = 0;
    for (const byte of bytes) {
        buffer = ((buffer << 8) | byte) & 0xffff;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            out += BASE32[(buffer >> bits) & 31] ?? "";
        }
    }
    return bits > 0 ? out + (BASE32[(buffer << (5 - bits)) & 31] ?? "") : out;
};

// Base64url of exactly `bytes` bytes.
const keyBytes = (bytes: number, what: string) =>
    z
        .string()
        .max(Math.ceil((bytes * 4) / 3))
        .refine((text) => fromBase64Url(text)?.length === bytes, { message: `${what}: ${bytes} bytes of base64url` });
export const HsigKeySchema = keyBytes(HSIG_PUBLIC_BYTES, "an hsig/1 public key");
export const HsigRootKeySchema = keyBytes(HSIG_ROOT_PUBLIC_BYTES, "an hsig-root/1 public key");
export const HkemKeySchema = keyBytes(HKEM_PUBLIC_BYTES, "an hkem/1 public key");
// A signature on the wire: an hsig/1 one, or for a recovery key's statement an hsig-root/1 one.
export const SigSchema = z
    .string()
    .max(Math.ceil((HSIG_ROOT_SIG_BYTES * 4) / 3))
    .refine((text) => [HSIG_SIG_BYTES, HSIG_ROOT_SIG_BYTES].includes(fromBase64Url(text)?.length ?? 0), { message: "a signature: hsig/1 or hsig-root/1 bytes in base64url" });

const KEY_LABEL = "intentic-network/4 key ";
const AUTHOR_LABEL = "intentic-network/4 author\n";

// The key id of an hsig/1 public key (base64url), or undefined for one that is not.
export const keyIdOf = (hsig: string): string | undefined => {
    const raw = fromBase64Url(hsig);
    return raw?.length === HSIG_PUBLIC_BYTES ? `ik${toBase32(sha256(concatBytes(utf8(`${KEY_LABEL}hsig/1\n`), raw)))}` : undefined;
};

// The author id of an inception statement: the hash of what it says, never of its signature, which hsig/1 makes anew on
// every signing. So an author cannot be given a second inception: another one is another author.
export const authorIdOf = (inception: Json): string => `ia${toBase32(sha256(concatBytes(utf8(AUTHOR_LABEL), canonicalBytes(inception))))}`;

// A device key as the key set records it: the hsig/1 key it signs with, the hkem/1 key a sealed record reaches it under,
// the s2s sandbox it belongs to (which an s2s vouch names), and a name a person reads.
export const DeviceKeySchema = z
    .object({
        hsig: HsigKeySchema,
        hkem: HkemKeySchema.exactOptional(),
        sandbox: z.string().min(1).max(100).exactOptional().describe("The s2s sandbox id, when the key is a sandbox's s2s/2 key."),
        name: z.string().min(1).max(100).exactOptional().describe("What a person calls the device."),
    })
    .catchall(z.json());
export type DeviceKey = z.infer<typeof DeviceKeySchema>;

// A recovery key: an s2s/2 recovery key's public half (hsig-root/1), named at inception, kept offline.
export const RecoveryKeySchema = z.object({ hsigRoot: HsigRootKeySchema }).catchall(z.json());
export type RecoveryKey = z.infer<typeof RecoveryKeySchema>;
// An s2s/2 recovery key's fingerprint (`isr2:`), all an s2s/2 identity document says of it: an inception may name the
// recovery key by it alone, and the key itself is shown later by a statement that carries it.
export const RecoveryFingerprintSchema = z.string().regex(/^isr2:[a-z2-7]{52}$/u, "a recovery key's fingerprint is isr2: and 52 base32 characters");

// s2s/2's fingerprints, computed the way `@intentic/sandbox-contract/s2s` keys.ts does, so a vouch it made is read here.
const s2sFingerprint = (prefix: string, keys: Json): string => `${prefix}${toBase32(sha256(canonicalBytes(keys)))}`;
export const s2sKeySetFingerprint = (keys: { readonly hsig: string; readonly hkem: string }): string => s2sFingerprint("isk2:", { hsig: keys.hsig, hkem: keys.hkem });
export const s2sRecoveryFingerprint = (keys: { readonly hsigRoot: string }): string => s2sFingerprint("isr2:", { hsigRoot: keys.hsigRoot });

// One signature to check, as the suite reads it: raw bytes throughout.
export interface SuiteCheck {
    readonly suite: "hsig/1" | "hsig-root/1";
    readonly domain: string;
    readonly message: Uint8Array;
    readonly signature: Uint8Array;
    readonly publicKey: Uint8Array;
}
// The host's suite verify. In TypeScript, `hsigVerify` from `@intentic/sandbox-contract/crypto` over the parsed bytes.
export type SuiteVerifier = (check: SuiteCheck) => boolean;
// The host signing a payload as the device: in a sandbox, `api.identity.sign(purpose, payload)`'s `sig.hsig`.
export type PayloadSigner = (purpose: SignPurpose, payload: Json) => Promise<string>;

// The message a device signs for a purpose: `ext:intentic.network/<purpose>\n` and the payload's canonical JSON.
export const signedMessage = (purpose: SignPurpose, payload: Json): Uint8Array => concatBytes(utf8(`ext:${NETWORK_EXTENSION}/${purpose}\n`), canonicalBytes(payload));

// Whether `sig` (base64url) is `publicKey`'s signature over the payload for this purpose, under hsig/1 for a device key or
// hsig-root/1 for a recovery key. Anything malformed is false.
export const verifyPayload = (input: {
    readonly verify: SuiteVerifier;
    readonly suite: SuiteCheck["suite"];
    readonly publicKey: string;
    readonly purpose: SignPurpose;
    readonly payload: Json;
    readonly sig: string;
}): boolean => {
    const signature = fromBase64Url(input.sig);
    const publicKey = fromBase64Url(input.publicKey);
    if (signature === undefined || publicKey === undefined) {
        return false;
    }
    let message: Uint8Array;
    try {
        message = signedMessage(input.purpose, input.payload);
    } catch {
        // allow(silent-catch): a payload JSON cannot carry was never signed, so it verifies nothing.
        return false;
    }
    return input.verify({ suite: input.suite, domain: EXTENSION_SUITE_DOMAIN, message, signature, publicKey });
};

// Signed times: UTC with milliseconds, one spelling, so they order as strings.
const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
export const AtSchema = z
    .string()
    .regex(AT, "a time is YYYY-MM-DDTHH:MM:SS.sssZ")
    .refine((text) => !Number.isNaN(Date.parse(text)) && new Date(text).toISOString() === text, { message: "a real time" });
