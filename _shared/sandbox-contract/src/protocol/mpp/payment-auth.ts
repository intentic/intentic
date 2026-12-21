import { type JsonValue, parseJsonWith } from "@intentic/base/json";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { z } from "zod";
import { canonicalJson, fromBase64Url, fromUtf8, toBase64Url, utf8 } from "../s2s/canonical.js";

/* THE MACHINE PAYMENTS PROTOCOL ON THE WIRE (2026-12-21). MPP is the `Payment` HTTP authentication scheme
 * (https://paymentauth.org/draft-httpauth-payment-01.html): a 402 carries one or more `WWW-Authenticate: Payment`
 * challenges, each naming a payment method, an intent and a base64url JSON `request`; the client answers one of them with
 * `Authorization: Payment <base64url JSON credential>` (or `Payment-Authorization` where the challenge's `header` says so),
 * echoing the challenge and adding the method's proof; a paid answer may carry a `Payment-Receipt`. Pure: this reads and
 * writes the wire, and decides nothing about whether to pay. */

// A JSON object as a request or a payload carries it.
export type JsonObject = { readonly [key: string]: JsonValue };

// One challenge of a WWW-Authenticate list: its scheme as sent, and its auth-params with names lowercased (RFC 9110 §11).
// A challenge carrying a token68 instead of params has `params` empty.
export interface AuthChallenge {
    readonly scheme: string;
    readonly params: ReadonlyMap<string, string>;
}

const TCHAR = /[!#$%&'*+\-.^_`|~0-9A-Za-z]/;
const TOKEN68_CHAR = /[A-Za-z0-9\-._~+/]/;
const isSpace = (char: string | undefined): boolean => char === " " || char === "\t" || char === "\r" || char === "\n";

// A cursor over one header value.
class Reader {
    at = 0;
    constructor(readonly text: string) {}
    get done(): boolean {
        return this.at >= this.text.length;
    }
    peek(offset = 0): string | undefined {
        return this.text[this.at + offset];
    }
    skipSpace(): void {
        while (isSpace(this.peek())) {
            this.at++;
        }
    }
    skipSpaceAndCommas(): void {
        while (isSpace(this.peek()) || this.peek() === ",") {
            this.at++;
        }
    }
    run(pattern: RegExp): string {
        const start = this.at;
        while (!this.done && pattern.test(this.peek() ?? "")) {
            this.at++;
        }
        return this.text.slice(start, this.at);
    }
    // A quoted-string with its escapes undone, or undefined where it never closes.
    quoted(): string | undefined {
        this.at++;
        let out = "";
        while (!this.done) {
            const char = this.peek();
            this.at++;
            if (char === '"') {
                return out;
            }
            if (char === "\\") {
                out += this.peek() ?? "";
                this.at++;
            } else {
                out += char;
            }
        }
        return undefined;
    }
}

// Whether the reader stands on `name BWS "="` followed by a value (a token or a quoted-string), which starts an auth-param
// rather than a new challenge's scheme or a token68's padding.
const atParam = (reader: Reader): boolean => {
    let ahead = 0;
    while (TCHAR.test(reader.peek(ahead) ?? "")) {
        ahead++;
    }
    if (ahead === 0) {
        return false;
    }
    while (isSpace(reader.peek(ahead))) {
        ahead++;
    }
    if (reader.peek(ahead) !== "=") {
        return false;
    }
    ahead++;
    while (isSpace(reader.peek(ahead))) {
        ahead++;
    }
    const next = reader.peek(ahead);
    return next === '"' || (next !== undefined && next !== "=" && next !== "," && TCHAR.test(next));
};

// One auth-param, or undefined where it is malformed.
const readParam = (reader: Reader): readonly [string, string] | undefined => {
    const name = reader.run(TCHAR).toLowerCase();
    reader.skipSpace();
    reader.at++; // "="
    reader.skipSpace();
    const value = reader.peek() === '"' ? reader.quoted() : reader.run(TCHAR);
    return value === undefined ? undefined : [name, value];
};

// A challenge's params, or undefined where one repeats a name or never closes its quote.
const readParams = (reader: Reader): Map<string, string> | undefined => {
    const params = new Map<string, string>();
    while (atParam(reader)) {
        const param = readParam(reader);
        if (param === undefined || params.has(param[0])) {
            return undefined;
        }
        params.set(param[0], param[1]);
        reader.skipSpace();
        if (reader.peek() !== ",") {
            return params;
        }
        reader.skipSpaceAndCommas();
    }
    return params;
};

// Past a broken challenge: its remaining params whole (a quoted comma included), up to the next comma that is followed by
// something other than a param.
const skipBroken = (reader: Reader): void => {
    while (!reader.done) {
        reader.skipSpace();
        const char = reader.peek();
        if (char === ",") {
            reader.skipSpaceAndCommas();
            if (!atParam(reader)) {
                return;
            }
            readParam(reader);
        } else if (char === '"') {
            reader.quoted();
        } else {
            reader.at++;
        }
    }
};

/**
 * Every challenge in a WWW-Authenticate value, as RFC 9110 §11.6.1 lists them (several header lines arrive joined by
 * commas). A challenge whose params repeat a name, or never close a quote, is dropped, the rest kept.
 */
export const parseAuthChallenges = (value: string): AuthChallenge[] => {
    const reader = new Reader(value);
    const challenges: AuthChallenge[] = [];
    reader.skipSpaceAndCommas();
    while (!reader.done) {
        const scheme = reader.run(TCHAR);
        reader.skipSpace();
        if (scheme === "") {
            // Not a challenge: on to the next comma.
            reader.run(/[^,]/);
        } else if (!atParam(reader) && TOKEN68_CHAR.test(reader.peek() ?? "")) {
            // A token68 in place of params: no Payment challenge carries one, so it is kept with none.
            reader.run(TOKEN68_CHAR);
            reader.run(/=/);
            challenges.push({ scheme, params: new Map() });
        } else {
            const params = readParams(reader);
            if (params === undefined) {
                skipBroken(reader);
            } else {
                challenges.push({ scheme, params });
            }
        }
        reader.skipSpaceAndCommas();
    }
    return challenges;
};

// A Payment challenge's auth-params as sent: the five every challenge carries, and the optional ones the credential
// echoes when present (draft-httpauth-payment §5.1). Unknown params are ignored, never echoed.
export interface MppChallenge {
    readonly id: string;
    readonly realm: string;
    readonly method: string;
    readonly intent: string;
    // The base64url JCS JSON as sent: echoed exactly, and hashed by a method that binds to it.
    readonly request: string;
    readonly expires?: string | undefined;
    readonly digest?: string | undefined;
    readonly description?: string | undefined;
    readonly header?: string | undefined;
    readonly opaque?: string | undefined;
}

const OPTIONAL_PARAMS = ["expires", "digest", "description", "header", "opaque"] as const;

// One Payment challenge read: its params, its decoded request and the request's bytes; or why it cannot be answered,
// with the method where it named one.
export type MppChallengeRead =
    | { readonly ok: true; readonly challenge: MppChallenge; readonly request: JsonObject; readonly requestBytes: Uint8Array }
    | { readonly ok: false; readonly method: string | undefined; readonly reason: string };

// Base64url, read with or without padding (the methods' specs accept both on decode).
export const decodeBase64Url = (text: string): Uint8Array | undefined => fromBase64Url(text.replace(/=+$/, ""));

// The UTF-8 JSON text of some bytes, read by `schema`; undefined where they are not UTF-8, not JSON or not its shape.
const decodedWith = <T>(bytes: Uint8Array | undefined, schema: z.ZodType<T>): T | undefined => {
    if (bytes === undefined) {
        return undefined;
    }
    let text: string;
    try {
        text = fromUtf8(bytes);
    } catch {
        // allow(silent-catch): bytes that are not UTF-8 are no JSON, said by the caller
        return undefined;
    }
    return parseJsonWith(text, schema);
};

const JsonObjectSchema: z.ZodType<JsonObject> = z.record(z.string(), z.json());

const readPayment = (params: ReadonlyMap<string, string>): MppChallengeRead => {
    const method = params.get("method");
    const required = { id: params.get("id"), realm: params.get("realm"), method, intent: params.get("intent"), request: params.get("request") };
    const missing = Object.entries(required).find(([, value]) => value === undefined || value === "");
    if (missing !== undefined) {
        return { ok: false, method, reason: `its challenge has no ${missing[0]}` };
    }
    const { id = "", realm = "", intent = "", request = "" } = required;
    if (method === undefined || !/^[a-z]+$/.test(method)) {
        return { ok: false, method, reason: "its challenge names no lowercase payment method" };
    }
    const requestBytes = decodeBase64Url(request);
    const decoded = decodedWith(requestBytes, JsonObjectSchema);
    if (requestBytes === undefined || decoded === undefined) {
        return { ok: false, method, reason: "its request is not a base64url JSON object" };
    }
    const optional = Object.fromEntries(OPTIONAL_PARAMS.flatMap((name) => (params.has(name) ? [[name, params.get(name)]] : [])));
    return { ok: true, challenge: { id, realm, method, intent, request, ...optional }, request: decoded, requestBytes };
};

/** Every `Payment` challenge in a WWW-Authenticate value, each read or with why it cannot be; other schemes are skipped. */
export const mppChallengesOf = (authenticate: string | null): MppChallengeRead[] =>
    authenticate === null
        ? []
        : parseAuthChallenges(authenticate)
              .filter((challenge) => challenge.scheme.toLowerCase() === "payment")
              .map((challenge) => readPayment(challenge.params));

const keccakHex = (bytes: Uint8Array): string => `0x${bytesToHex(keccak_256(bytes))}`;

/**
 * The EIP-3009 nonce of a `usdc` charge on an EVM chain (https://paymentauth.org/draft-usdc-charge-00.html §7): keccak256
 * of the JCS object naming the challenge, its method and intent, and the keccak256 of the request's exact JSON bytes, so
 * one signed authorization can pay this challenge and no other.
 */
export const usdcEvmNonce = (challenge: Pick<MppChallenge, "id" | "realm">, requestBytes: Uint8Array): string =>
    keccakHex(utf8(canonicalJson({ id: challenge.id, method: "usdc", realm: challenge.realm, intent: "charge", requestHash: keccakHex(requestBytes) })));

// The challenge as a credential echoes it: the required params and every optional one it carried, unchanged.
const echoOf = (challenge: MppChallenge): Record<string, string> =>
    Object.fromEntries(Object.entries(challenge).filter((entry): entry is [string, string] => entry[1] !== undefined));

/**
 * A credential's header value: `Payment ` and the base64url (no padding) of the canonical JSON of the echoed challenge,
 * the method's payload and, where given, the payer's identifier (§5.2).
 */
export const mppCredential = (challenge: MppChallenge, payload: JsonObject, source?: string): string => {
    const echoed = { challenge: echoOf(challenge), payload };
    const credential = source === undefined ? echoed : { ...echoed, source };
    return `Payment ${toBase64Url(utf8(canonicalJson(credential)))}`;
};

// The field a challenge has its credential sent in: `Authorization`, or `Payment-Authorization` where its `header` selects
// it; undefined for any other value, which no credential may answer (§5.2).
export const credentialFieldOf = (challenge: Pick<MppChallenge, "header">): "Authorization" | "Payment-Authorization" | undefined => {
    if (challenge.header === undefined) {
        return "Authorization";
    }
    return challenge.header.toLowerCase() === "payment-authorization" ? "Payment-Authorization" : undefined;
};

// A `Payment-Receipt` (§5.3): `status` is "success" on any receipt a server may send; `reference` the method's own (a
// transaction hash, a Solana signature); the rest where the method adds them.
const MppReceiptSchema = z.object({
    status: z.string(),
    method: z.string().optional().catch(undefined),
    reference: z.string().optional().catch(undefined),
    timestamp: z.string().optional().catch(undefined),
    challengeId: z.string().optional().catch(undefined),
});
export type MppReceipt = z.infer<typeof MppReceiptSchema>;

/** A `Payment-Receipt` header read, or undefined where there is none or it is not a receipt. */
export const parseMppReceipt = (value: string | null): MppReceipt | undefined =>
    value === null ? undefined : decodedWith(decodeBase64Url(value.trim()), MppReceiptSchema);

// An RFC 9457 problem as MPP servers word a refusal.
const ProblemSchema = z.object({
    type: z.string().optional().catch(undefined),
    title: z.string().optional().catch(undefined),
    detail: z.string().optional().catch(undefined),
});

/** The problem a refusal's RFC 9457 body names (`verification-failed: Invalid payment proof`), or undefined. */
export const mppProblemOf = (body: string): string | undefined => {
    const problem = parseJsonWith(body, ProblemSchema);
    const type = problem?.type?.replace(/^https:\/\/paymentauth\.org\/problems\//, "");
    const words = [type, problem?.detail ?? problem?.title].filter((part) => part !== undefined && part !== "").join(": ");
    return words === "" ? undefined : words.slice(0, 200);
};
