import type { WalletApprover } from "@intentic/api-contract";
import { cosignChallenge, type PasskeyCosign, type PasskeyCosignChallenge } from "@intentic/sandbox-contract/protocol/s2s/passkey-cosign";
import { t } from "@intentic/ui/i18n";
import { z } from "zod";

// THE WALLET'S PASSKEYS, in the browser (2026-12-21). An approver is a passkey made here for the wallet alone, with the
// editor's host as its relying party, whose public key the platform keeps (api `wallet.pinApprover`). An approval the
// wallet asks a passkey for carries a co-signature (sandbox-contract s2s/passkey-cosign.ts): an ordinary WebAuthn
// assertion whose challenge is the digest of exactly what is approved, which the platform checks with the key it kept.
// The ceremony is the same one the approvals queue runs (_extensions/approvals passkeyApprove.ts), only the challenge
// comes from the subject rather than from a daemon.

/** Refused before or by the ceremony, in words a person reads. */
export class WalletPasskeyError extends Error {}

// The algorithms the platform verifies (PasskeyCosignAlgSchema), in the order an authenticator should prefer them.
const ALGORITHMS = [-7, -8, -257] as const;
type Alg = (typeof ALGORITHMS)[number];
const isAlg = (value: number): value is Alg => ALGORITHMS.some((alg) => alg === value);

// Long enough for a person to find their phone or key.
const CEREMONY_MS = 120_000;

// Over a fresh ArrayBuffer, never a shared one: the WebAuthn API's BufferSource refuses the shared kind.
const bytesOfBase64Url = (base64url: string): Uint8Array<ArrayBuffer> => {
    const padded = base64url
        .replaceAll(`-`, `+`)
        .replaceAll(`_`, `/`)
        .padEnd(Math.ceil(base64url.length / 4) * 4, `=`);
    const binary = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
};

const base64UrlOf = (buffer: ArrayBuffer): string =>
    btoa(String.fromCodePoint(...new Uint8Array(buffer)))
        .replaceAll(`+`, `-`)
        .replaceAll(`/`, `_`)
        .replace(/=+$/u, ``);

export const passkeysAvailable = (): boolean => `PublicKeyCredential` in globalThis;

// A credential the ceremony answered with, as the browser's own classes say it is.
type Assertion = PublicKeyCredential & { readonly response: AuthenticatorAssertionResponse };
type Attestation = PublicKeyCredential & { readonly response: AuthenticatorAttestationResponse };
const isAssertion = (credential: Credential | null): credential is Assertion =>
    credential instanceof PublicKeyCredential && credential.response instanceof AuthenticatorAssertionResponse;
const isAttestation = (credential: Credential | null): credential is Attestation =>
    credential instanceof PublicKeyCredential && credential.response instanceof AuthenticatorAttestationResponse;

/** The browser's credential store, or a suite's stand-in for it. */
export type Credentials = Pick<CredentialsContainer, `get` | `create`>;
const browserCredentials = (): Credentials => navigator.credentials;

/**
 * A co-signature over `challenge` by one of `approvers` (those scoped to `rpId`, the editor's host): the person picks
 * which passkey and the authenticator checks them. Throws WalletPasskeyError when none is held here or none was used,
 * and the browser's own DOMException when the person cancels.
 */
export const cosignWithPasskey = async (
    challenge: PasskeyCosignChallenge,
    approvers: readonly WalletApprover[],
    rpId: string,
    credentials: Credentials = browserCredentials(),
): Promise<PasskeyCosign> => {
    const usable = approvers.filter((approver) => approver.rpId === rpId);
    if (usable.length === 0) {
        throw new WalletPasskeyError(t(`wallet.passkey.noneHere`, { host: rpId }));
    }
    const credential = await credentials.get({
        publicKey: {
            rpId,
            challenge: bytesOfBase64Url(cosignChallenge(challenge)),
            timeout: CEREMONY_MS,
            userVerification: `required`,
            allowCredentials: usable.map((approver) => ({ type: `public-key` as const, id: bytesOfBase64Url(approver.credentialId) })),
        },
    });
    if (!isAssertion(credential)) {
        throw new WalletPasskeyError(t(`wallet.passkey.noneUsed`));
    }
    const used = base64UrlOf(credential.rawId);
    const approver = usable.find((candidate) => candidate.credentialId === used);
    if (approver === undefined) {
        throw new WalletPasskeyError(t(`wallet.passkey.notAnApprover`));
    }
    const cosign: PasskeyCosign = {
        v: 1,
        challenge,
        credentialId: approver.credentialId,
        publicKey: approver.publicKey,
        rpId,
        authenticatorData: base64UrlOf(credential.response.authenticatorData),
        clientDataJSON: base64UrlOf(credential.response.clientDataJSON),
        signature: base64UrlOf(credential.response.signature),
    };
    if (approver.label !== undefined) {
        cosign.label = approver.label;
    }
    return cosign;
};

// The JWK members each algorithm's key is made of (passkey-cosign.ts `importable`); the export's others (`ext`,
// `key_ops`, `alg`) are no part of the key and not strings, which the stored record holds only.
const KeyMembersSchema = z.object({
    kty: z.string(),
    crv: z.string().optional(),
    x: z.string().optional(),
    y: z.string().optional(),
    n: z.string().optional(),
    e: z.string().optional(),
});

// Each algorithm WebAuthn names by its COSE number, as WebCrypto imports it; the authenticator picks, not this code.
const IMPORT = {
    [-7]: { name: `ECDSA`, namedCurve: `P-256` },
    [-8]: { name: `Ed25519` },
    [-257]: { name: `RSASSA-PKCS1-v1_5`, hash: `SHA-256` },
} satisfies Record<Alg, EcKeyImportParams | Algorithm | RsaHashedImportParams>;

/** A new passkey's public key (SubjectPublicKeyInfo, as WebAuthn hands it) as the JWK the platform verifies with. */
const jwkOfPublicKey = async (spki: ArrayBuffer, alg: Alg): Promise<Record<string, string>> => {
    const key = await crypto.subtle.importKey(`spki`, spki, IMPORT[alg], true, [`verify`]);
    const members = KeyMembersSchema.parse(await crypto.subtle.exportKey(`jwk`, key));
    const jwk: Record<string, string> = {};
    for (const [member, value] of Object.entries(members)) {
        if (value !== undefined) {
            jwk[member] = value;
        }
    }
    return jwk;
};

export interface NewApproverKey {
    readonly credentialId: string;
    readonly publicKey: { readonly alg: Alg; readonly jwk: Record<string, string> };
}

/**
 * Makes a passkey for approving this wallet's payments, scoped to `rpId`. Its user handle is random, never the
 * person's sign-in one, so making it can never replace a passkey they sign in with on the same site.
 */
export const createApproverKey = async (
    options: { readonly rpId: string; readonly account: string; readonly exclude: readonly string[] },
    credentials: Credentials = browserCredentials(),
): Promise<NewApproverKey> => {
    const credential = await credentials.create({
        publicKey: {
            rp: { id: options.rpId, name: `Intentic` },
            user: { id: crypto.getRandomValues(new Uint8Array(16)), name: options.account, displayName: t(`wallet.passkey.displayName`) },
            challenge: crypto.getRandomValues(new Uint8Array(32)),
            pubKeyCredParams: ALGORITHMS.map((alg) => ({ type: `public-key` as const, alg })),
            timeout: CEREMONY_MS,
            attestation: `none`,
            excludeCredentials: options.exclude.map((id) => ({ type: `public-key` as const, id: bytesOfBase64Url(id) })),
            authenticatorSelection: { residentKey: `preferred`, userVerification: `required` },
        },
    });
    if (!isAttestation(credential)) {
        throw new WalletPasskeyError(t(`wallet.passkey.noneMade`));
    }
    const alg = credential.response.getPublicKeyAlgorithm();
    const spki = credential.response.getPublicKey();
    if (spki === null || !isAlg(alg)) {
        throw new WalletPasskeyError(t(`wallet.passkey.unsupportedKey`));
    }
    return { credentialId: base64UrlOf(credential.rawId), publicKey: { alg, jwk: await jwkOfPublicKey(spki, alg) } };
};
