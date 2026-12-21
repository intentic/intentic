import { createHash, createPrivateKey, type KeyObject, randomBytes, sign } from "node:crypto";
import { z } from "zod";

/* THE TWO JWTS EVERY COINBASE CDP CALL CARRIES (2026-12-21), written to the cdp-sdk's own auth (typescript
 * src/auth/utils/jwt.ts, http.ts; docs.cdp.coinbase.com/api-reference/v2/authentication) rather than through it: the
 * SDK brings viem, axios and a client the platform would only use these few calls of.
 *
 *   Authorization: Bearer <JWT>   the API key's: header {alg, kid: key id, typ: "JWT", nonce}, claims {sub: key id,
 *                                 iss: "cdp", iat, nbf, exp: +120 s, uris: ["POST api.cdp.coinbase.com/platform/v2/…"]}.
 *                                 An Ed25519 key (base64 of seed‖public, 64 bytes) signs EdDSA, an EC P-256 PEM ES256.
 *   X-Wallet-Auth: <JWT>          the Wallet Secret's, on every POST/PUT/DELETE under /evm/accounts (creating an
 *                                 account, signing, sending): ES256, header {alg, typ}, claims {iat, nbf, jti, uris,
 *                                 reqHash}, reqHash the hex SHA-256 of the body's compact JSON with keys sorted at
 *                                 every depth. CDP holds it valid for a minute and the Bearer for two. */

const BEARER_TTL_S = 120;

export interface CdpCredentials {
    readonly apiKeyId: string;
    readonly apiKeySecret: string;
    readonly walletSecret: string;
}

// A request as both JWTs name it: `uris` is "<METHOD> <host><path>", the path without its query.
export interface CdpRequest {
    readonly method: string;
    readonly url: URL;
    // The JSON body as sent, or undefined for none; the wallet JWT's reqHash covers it.
    readonly body?: JsonValue;
}

const JsonSchema = z.json();
export type JsonValue = z.infer<typeof JsonSchema>;
const JsonObjectSchema = z.record(z.string(), JsonSchema);

const base64Url = (bytes: Buffer | string): string => Buffer.from(bytes).toString(`base64url`);

interface JwtHeader {
    readonly alg: `EdDSA` | `ES256`;
    readonly typ: `JWT`;
    readonly kid?: string;
    readonly nonce?: string;
}

const jwt = <Claims>(header: JwtHeader, claims: Claims, signer: (input: Buffer) => Buffer): string => {
    const input = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claims))}`;
    return `${input}.${base64Url(signer(Buffer.from(input)))}`;
};

interface ApiKey {
    readonly alg: `EdDSA` | `ES256`;
    readonly key: KeyObject;
}

// The API key secret as CDP hands it out: a PEM EC key (either PKCS#8 or SEC1 armour), or base64 of an Ed25519 seed
// followed by its public key. Anything else is a configuration mistake, said at the first call.
const apiKeyOf = (secret: string): ApiKey => {
    const text = secret.replace(/\\n/g, `\n`).trim();
    if (text.startsWith(`-----BEGIN`)) {
        return { alg: `ES256`, key: createPrivateKey(text) };
    }
    const raw = Buffer.from(text, `base64`);
    if (raw.length !== 64) {
        throw new Error(`CDP_API_KEY_SECRET is neither an EC key in PEM nor a base64 Ed25519 key of 64 bytes`);
    }
    return {
        alg: `EdDSA`,
        key: createPrivateKey({ format: `jwk`, key: { kty: `OKP`, crv: `Ed25519`, d: base64Url(raw.subarray(0, 32)), x: base64Url(raw.subarray(32)) } }),
    };
};

// The Wallet Secret: base64 of a PKCS#8 DER EC P-256 key.
const walletKeyOf = (secret: string): KeyObject => createPrivateKey({ key: Buffer.from(secret.trim(), `base64`), format: `der`, type: `pkcs8` });

const signWith = (apiKey: ApiKey, input: Buffer): Buffer => {
    if (apiKey.alg === `EdDSA`) {
        // allow(crypto-primitives): CDP's API key is an Ed25519 key it issued; its Bearer JWT is EdDSA by CDP's design
        return sign(null, input, apiKey.key);
    }
    // allow(crypto-primitives): CDP's ECDSA API key signs ES256 JWTs by CDP's design; JOSE wants r‖s, not DER
    return sign(`sha256`, input, { key: apiKey.key, dsaEncoding: `ieee-p1363` });
};

const uriOf = (request: CdpRequest): string => `${request.method.toUpperCase()} ${request.url.host}${request.url.pathname}`;

// Keys sorted at every depth, arrays kept in order: the form CDP hashes a body in (cdp-sdk utils/sortKeys.ts).
export const sortedJson = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) {
        return value.map(sortedJson);
    }
    const object = JsonObjectSchema.safeParse(value);
    return object.success ? Object.fromEntries(Object.entries(object.data).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, entry]) => [key, sortedJson(entry)])) : value;
};

export const requestHash = (body: JsonValue): string => createHash(`sha256`).update(JSON.stringify(sortedJson(body))).digest(`hex`);

// Whether a body carries anything to hash: the SDK leaves reqHash out for none and for an empty object.
const hashable = (body: JsonValue | undefined): body is JsonValue => {
    const object = JsonObjectSchema.safeParse(body);
    return object.success ? Object.keys(object.data).length > 0 : body !== undefined && body !== null;
};

// The calls the Wallet Secret must vouch for (cdp-sdk auth/utils/http.ts requiresWalletAuth, the accounts' part).
const needsWalletAuth = (request: CdpRequest): boolean =>
    /\/(evm|solana)\/accounts/.test(request.url.pathname) && [`POST`, `PUT`, `DELETE`].includes(request.method.toUpperCase());

interface WalletClaims {
    readonly iat: number;
    readonly nbf: number;
    readonly jti: string;
    readonly uris: readonly string[];
    readonly reqHash?: string;
}

export interface CdpSigner {
    // The request's headers: Authorization always, X-Wallet-Auth where CDP asks for it.
    readonly headers: (request: CdpRequest) => Headers;
}

export const cdpSigner = (credentials: CdpCredentials, now: () => Date = () => new Date()): CdpSigner => {
    // Parsed at the first call rather than at boot, so a platform with the wallet off never reads them.
    let apiKey: ApiKey | undefined;
    let walletKey: KeyObject | undefined;
    return {
        headers: (request) => {
            apiKey ??= apiKeyOf(credentials.apiKeySecret);
            const at = Math.floor(now().getTime() / 1000);
            const key = apiKey;
            const bearer = jwt(
                { alg: key.alg, kid: credentials.apiKeyId, typ: `JWT`, nonce: randomBytes(16).toString(`hex`) },
                { sub: credentials.apiKeyId, iss: `cdp`, iat: at, nbf: at, exp: at + BEARER_TTL_S, uris: [uriOf(request)] },
                (input) => signWith(key, input),
            );
            const headers = new Headers({ authorization: `Bearer ${bearer}` });
            if (needsWalletAuth(request)) {
                walletKey ??= walletKeyOf(credentials.walletSecret);
                const signer = walletKey;
                const claims: WalletClaims = {
                    iat: at,
                    nbf: at,
                    jti: randomBytes(16).toString(`hex`),
                    uris: [uriOf(request)],
                    reqHash: hashable(request.body) ? requestHash(request.body) : undefined,
                };
                headers.set(
                    `x-wallet-auth`,
                    jwt({ alg: `ES256`, typ: `JWT` }, claims, (input) =>
                        // allow(crypto-primitives): CDP's Wallet Secret is a P-256 key it issued; X-Wallet-Auth is ES256 by CDP's design
                        sign(`sha256`, input, { key: signer, dsaEncoding: `ieee-p1363` }),
                    ),
                );
            }
            return headers;
        },
    };
};

// CDP takes an idempotency key only as a UUID v4 (docs.cdp.coinbase.com/api-reference/v2/idempotency). Derived from a
// seed (a payment's id, an account's name) rather than drawn, so a retry of the same act carries the same key and CDP
// answers it once.
export const idempotencyKeyOf = (seed: string): string => {
    const bytes = createHash(`sha256`).update(`intentic-cdp-idempotency/1:${seed}`).digest().subarray(0, 16);
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
    const hex = bytes.toString(`hex`);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
