import type { WalletApprover } from "@intentic/api-contract";
import { createApproverKey, type Credentials } from "./walletPasskey";

// A FAKE AUTHENTICATOR FOR THE WALLET'S SUITES, holding real P-256 keys: `create` makes one and hands back its public key
// the way a browser does (SubjectPublicKeyInfo, COSE -7), and `get` signs `authenticatorData || SHA-256(clientDataJSON)`
// with it, DER-encoded as WebAuthn sends it, so what the editor builds from its answer can be checked with the
// contract's own verifier. The browser's credential classes are stood in for on the global, as a test DOM has none.

const base64Url = (bytes: Uint8Array): string =>
    btoa(String.fromCodePoint(...bytes))
        .replaceAll(`+`, `-`)
        .replaceAll(`/`, `_`)
        .replace(/=+$/u, ``);

class FakeAssertionResponse {
    constructor(
        readonly authenticatorData: ArrayBuffer,
        readonly clientDataJSON: ArrayBuffer,
        readonly signature: ArrayBuffer,
    ) {}
    readonly userHandle = null;
}
class FakeAttestationResponse {
    constructor(
        private readonly spki: ArrayBuffer,
        private readonly alg: number,
    ) {}
    getPublicKey(): ArrayBuffer {
        return this.spki;
    }
    getPublicKeyAlgorithm(): number {
        return this.alg;
    }
}
class FakeCredential implements Credential {
    constructor(
        readonly rawId: ArrayBuffer,
        readonly response: FakeAssertionResponse | FakeAttestationResponse,
    ) {}
    readonly type = `public-key`;
    get id(): string {
        return base64Url(new Uint8Array(this.rawId));
    }
}
Object.assign(globalThis, {
    PublicKeyCredential: FakeCredential,
    AuthenticatorAssertionResponse: FakeAssertionResponse,
    AuthenticatorAttestationResponse: FakeAttestationResponse,
});

const fresh = (bytes: Uint8Array): ArrayBuffer => {
    const out = new ArrayBuffer(bytes.length);
    new Uint8Array(out).set(bytes);
    return out;
};

const sha256 = async (bytes: Uint8Array): Promise<Uint8Array> => new Uint8Array(await crypto.subtle.digest(`SHA-256`, fresh(bytes)));

// One ASN.1 INTEGER of a raw half of an ECDSA signature: leading zeros dropped, one put back where the high bit is set.
const derInteger = (half: Uint8Array): number[] => {
    let start = 0;
    while (start < half.length - 1 && half[start] === 0) {
        start += 1;
    }
    const value = half.slice(start);
    const body = (value[0] ?? 0) >= 0x80 ? [0, ...value] : value;
    return [0x02, body.length, ...body];
};
const der = (raw: Uint8Array): Uint8Array => {
    const r = derInteger(raw.slice(0, 32));
    const s = derInteger(raw.slice(32));
    return Uint8Array.from([0x30, r.length + s.length, ...r, ...s]);
};

// User present and user verified (passkey-cosign.ts), then a zero counter.
const FLAGS = 0x05;

export interface FakeAuthenticator {
    /** The browser's credential store, as the ceremonies take it. */
    readonly credentials: Credentials;
    /** Makes a passkey through the editor's own `createApproverKey`, as the wallet's approver it would be pinned as. */
    readonly approver: (label?: string) => Promise<WalletApprover>;
    /** The next `get` fails with this, as a browser's does when the person closes its sheet. */
    readonly refuse: (error: Error) => void;
    /** What the last `get` offered: the credential ids it allowed. */
    readonly asked: () => { readonly allowCredentials: readonly string[] };
}

export const fakeAuthenticator = async (rpId: string): Promise<FakeAuthenticator> => {
    const keys = new Map<string, { readonly pair: CryptoKeyPair; readonly id: Uint8Array }>();
    let refusal: Error | undefined;
    let allowed: string[] = [];
    const credentials: Credentials = {
        create: async () => {
            const pair = await crypto.subtle.generateKey({ name: `ECDSA`, namedCurve: `P-256` }, true, [`sign`, `verify`]);
            const id = crypto.getRandomValues(new Uint8Array(16));
            keys.set(base64Url(id), { pair, id });
            const spki = await crypto.subtle.exportKey(`spki`, pair.publicKey);
            return new FakeCredential(fresh(id), new FakeAttestationResponse(spki, -7));
        },
        get: async (options) => {
            if (refusal !== undefined) {
                const thrown = refusal;
                refusal = undefined;
                throw thrown;
            }
            const publicKey = options?.publicKey;
            allowed = (publicKey?.allowCredentials ?? []).map((entry) =>
                base64Url(new Uint8Array(entry.id instanceof ArrayBuffer ? entry.id : entry.id.buffer)),
            );
            // A held passkey the site allowed; failing that, any it holds, as an authenticator ignoring the list would.
            const id = allowed.find((candidate) => keys.has(candidate)) ?? [...keys.keys()][0];
            const held = id === undefined ? undefined : keys.get(id);
            if (publicKey === undefined || held === undefined) {
                throw new DOMException(`No passkey.`, `NotAllowedError`);
            }
            const challenge = new Uint8Array(publicKey.challenge instanceof ArrayBuffer ? publicKey.challenge : publicKey.challenge.buffer);
            const clientDataJSON = new TextEncoder().encode(
                JSON.stringify({ type: `webauthn.get`, challenge: base64Url(challenge), origin: `https://${rpId}` }),
            );
            const authenticatorData = Uint8Array.from([...(await sha256(new TextEncoder().encode(rpId))), FLAGS, 0, 0, 0, 0]);
            const signed = Uint8Array.from([...authenticatorData, ...(await sha256(clientDataJSON))]);
            const raw = new Uint8Array(await crypto.subtle.sign({ name: `ECDSA`, hash: `SHA-256` }, held.pair.privateKey, fresh(signed)));
            const response = new FakeAssertionResponse(fresh(authenticatorData), fresh(clientDataJSON), fresh(der(raw)));
            return new FakeCredential(fresh(held.id), response);
        },
    };
    return {
        credentials,
        approver: async (label) => {
            const key = await createApproverKey({ rpId, account: `ada@example.com`, exclude: [] }, credentials);
            const approver: WalletApprover = {
                credentialId: key.credentialId,
                publicKey: key.publicKey,
                rpId,
                createdAt: `2026-12-21T09:00:00.000Z`,
            };
            if (label !== undefined) {
                approver.label = label;
            }
            return approver;
        },
        refuse: (error) => {
            refusal = error;
        },
        asked: () => ({ allowCredentials: allowed }),
    };
};
