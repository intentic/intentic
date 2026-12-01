import { createHash } from "node:crypto";
import { HSIG_ROOT_SUITE, type HsigPublicKey, hsigPublicFromBytes, hsigSigFromBytes, hsigVerify } from "@intentic/sandbox-contract/crypto";
import { prettifyError, z } from "zod";

// THE RELEASE'S SECOND, POST-QUANTUM SIGNATURE (docs/architecture/cryptography.md: hsig-root/1, Ed25519 and
// SLH-DSA-SHA2-256s). The minisign signature (release-signature.ts) is Ed25519 alone, which a quantum computer breaks;
// this one holds while either Ed25519 or SLH-DSA does, and SLH-DSA rests on hash functions, not on any lattice.
//
// Two formats, both made by _tools/scripts/release/release-pq-sign.mjs with the RELEASE_PQ_SIGNING_SEED secret:
// - SHA256SUMS.slh.sig, a release asset written after SHA256SUMS (so the sums never list it): JSON
//   { suite, domain, keyId, version, sig }, the signature over "<version>\n" then the bytes of SHA256SUMS, under the
//   domain "intentic-release-sums". The version is inside what is signed, so an older release's sums cannot answer for
//   a newer one; the field beside it only lets a refusal say which release it was made for.
// - latest.json's `pqSignature` on each platform, for the desktop updater, which checks the installer it downloaded
//   rather than the sums (latest.json is itself listed in them): the signature over "<version>\n<platform>\n<sha256>\n",
//   the installer's SHA-256 in lower-case hex, under "intentic-desktop-update". The Rust side is the desktop app's
//   src/update/pq.rs.
//
// The release script imports this module to check what it just signed the way every agent will.

/** The release asset that carries the post-quantum signature over SHA256SUMS. */
export const PQ_SUMS_SIGNATURE = "SHA256SUMS.slh.sig";
/** The hsig-root/1 domain of the signature over SHA256SUMS. */
export const RELEASE_SUMS_DOMAIN = "intentic-release-sums";
/** The hsig-root/1 domain of the desktop installer signatures in latest.json. */
export const DESKTOP_UPDATE_DOMAIN = "intentic-desktop-update";

/** SHA256SUMS.slh.sig, as it is written. */
export const PqSumsSignatureSchema = z.object({
    suite: z.literal(HSIG_ROOT_SUITE),
    domain: z.literal(RELEASE_SUMS_DOMAIN),
    keyId: z.string().min(1),
    version: z.string().min(1),
    sig: z.string().min(1),
});
export type PqSumsSignature = z.infer<typeof PqSumsSignatureSchema>;

/** A post-quantum release key, parsed, and its key id. */
export interface PqPublicKey {
    readonly key: HsigPublicKey;
    readonly keyId: string;
}

/** A post-quantum key's short name: the first 16 hex digits of the SHA-256 of its 96 bytes. */
export const pqKeyId = (publicKey: Uint8Array): string => createHash("sha256").update(publicKey).digest("hex").slice(0, 16);

/** What the signature over SHA256SUMS signs: the release version and a newline, then the file's bytes. */
export const releaseSumsMessage = (version: string, sums: Uint8Array): Uint8Array =>
    new Uint8Array(Buffer.concat([Buffer.from(`${version}\n`), sums]));

/** What a desktop installer's signature signs: the version, the latest.json platform and the installer's SHA-256. */
export const desktopUpdateMessage = (version: string, platform: string, sha256: string): Uint8Array =>
    new Uint8Array(Buffer.from(`${version}\n${platform}\n${sha256}\n`));

const BASE64URL = /^[A-Za-z0-9_-]+$/u;

// Node's base64url decoder skips what it cannot read, so a damaged field would decode to fewer bytes without a word.
const fromBase64url = (text: string, what: string): Uint8Array => {
    if (!BASE64URL.test(text)) {
        throw new Error(`${what} is not base64url`);
    }
    return new Uint8Array(Buffer.from(text, "base64url"));
};

/** An hsig-root/1 public key from its base64url, and its key id. Throws on anything else. */
export const parsePqPublicKey = (text: string): PqPublicKey => {
    const bytes = fromBase64url(text, "the post-quantum release key");
    const key = hsigPublicFromBytes(HSIG_ROOT_SUITE, bytes);
    if (key === undefined) {
        throw new Error(`the post-quantum release key is ${bytes.length} bytes, not an ${HSIG_ROOT_SUITE} key`);
    }
    return { key, keyId: pqKeyId(bytes) };
};

/** SHA256SUMS.slh.sig taken apart. Throws, saying what is wrong, on anything that is not one. */
export const parsePqSumsSignature = (text: string): PqSumsSignature => {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        // allow(silent-catch): said as the refusal below, which names the file
        parsed = undefined;
    }
    const signature = PqSumsSignatureSchema.safeParse(parsed);
    if (!signature.success) {
        throw new Error(`${PQ_SUMS_SIGNATURE} is not an ${HSIG_ROOT_SUITE} signature over the sums: ${prettifyError(signature.error)}`);
    }
    return signature.data;
};

/**
 * Throws, saying what failed, unless `signatureText` (SHA256SUMS.slh.sig) is `publicKeyText`'s hsig-root/1 signature
 * over these SHA256SUMS bytes for release `version`. Checked by every agent before it trusts the sums once a post-quantum
 * release key is built in, and by the release before it publishes them.
 */
export const verifyPqSignedSums = (sums: Uint8Array, signatureText: string, publicKeyText: string, version: string): void => {
    const { key, keyId } = parsePqPublicKey(publicKeyText);
    const signature = parsePqSumsSignature(signatureText);
    if (signature.keyId !== keyId) {
        throw new Error(`it is signed by post-quantum key ${signature.keyId}, not the release's ${keyId}`);
    }
    if (signature.version !== version) {
        throw new Error(`it is for release ${signature.version}, not ${version}`);
    }
    const bytes = fromBase64url(signature.sig, "its sig");
    const sig = hsigSigFromBytes(HSIG_ROOT_SUITE, bytes);
    if (sig === undefined) {
        throw new Error(`its sig is ${bytes.length} bytes, not an ${HSIG_ROOT_SUITE} signature`);
    }
    if (!hsigVerify(HSIG_ROOT_SUITE, RELEASE_SUMS_DOMAIN, releaseSumsMessage(version, sums), sig, key)) {
        throw new Error("the signature does not match the file");
    }
};
