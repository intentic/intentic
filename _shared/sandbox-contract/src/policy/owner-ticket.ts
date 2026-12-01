import { createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from "node:crypto";
import { SANDBOX_ID } from "../ids/tunnel-ids.js";
import type { HsigKeyPair, HsigPublicKey } from "../protocol/crypto/index.js";
import { openHybridToken, signHybridToken } from "./platform-tokens/hybrid-token.js";

// The platform's signed word for who owns a HOSTED sandbox, so a signed-in browser skips a second Google prompt. A
// hosted-only exception: the platform already controls the machine, so gains no new power by vouching for its owner
// too. Signed with the grant's own Ed25519 key but a different prefix; short-lived, spent once.

const TICKET_PREFIX = "ot1";
// The same ticket signed with hsig/1 (hybrid-token.ts), by the hybrid key beside the grant's, minted only for a hosted
// daemon that names it on its announce.
const TICKET_PREFIX_PQ = "ot2";

// Long enough for one round trip to the daemon; short enough a ticket lifted from a log is worthless when read.
export const OWNER_TICKET_TTL_MS = 5 * 60_000;

// The env var carrying the platform's key on a hosted machine; absent elsewhere, keeping this hosted-only.
export const ENV_PLATFORM_PUBLIC_KEY = "PLATFORM_PUBLIC_KEY";
// The hybrid key's public half (base64url), beside it.
export const ENV_PLATFORM_PUBLIC_KEY_PQ = "PLATFORM_PUBLIC_KEY_PQ";

const base64url = (bytes: Buffer): string => bytes.toString("base64url");

// The signed claim, times in seconds like the grant's.
export interface OwnerTicket {
    readonly sandboxId: string;
    readonly email: string;
    readonly issuedAt: number;
    readonly expiresAt: number;
}

export const isOwnerTicket = (bearer: string): boolean => bearer.startsWith(`${TICKET_PREFIX}.`) || isOwnerTicketPq(bearer);

// Whether a bearer is the hsig/1 version, which only the platform's hybrid key verifies.
export const isOwnerTicketPq = (bearer: string): boolean => bearer.startsWith(`${TICKET_PREFIX_PQ}.`);

export interface OwnerTicketClaim {
    readonly sandboxId: string;
    readonly email: string;
    readonly issuedAtMs: number;
    readonly ttlMs?: number;
}

// The payload both versions sign, checked before anything is signed.
const ticketPayload = (claim: OwnerTicketClaim): Buffer => {
    if (!SANDBOX_ID.test(claim.sandboxId)) {
        throw new Error(`an owner ticket names a 12-hex sandbox id, got "${claim.sandboxId}"`);
    }
    if (claim.email === "") {
        throw new Error("an owner ticket names an owner");
    }
    const iat = Math.floor(claim.issuedAtMs / 1000);
    const exp = Math.floor((claim.issuedAtMs + (claim.ttlMs ?? OWNER_TICKET_TTL_MS)) / 1000);
    return Buffer.from(JSON.stringify({ sub: claim.sandboxId, email: claim.email.toLowerCase(), iat, exp }), "utf8");
};

export const mintOwnerTicket = (privateKeyPem: string, claim: OwnerTicketClaim): string => {
    const payload = ticketPayload(claim);
    // allow(crypto-primitives): ot1, the classical ticket, minted for a daemon that has not announced it verifies ot2
    const signature = edSign(null, payload, createPrivateKey(privateKeyPem));
    return `${TICKET_PREFIX}.${base64url(payload)}.${base64url(signature)}`;
};

// The same ticket signed with the platform's hsig/1 key: `ot2.<payload>.<hybrid signature>`.
export const mintOwnerTicketPq = (keys: HsigKeyPair, claim: OwnerTicketClaim): string => signHybridToken(TICKET_PREFIX_PQ, ticketPayload(claim), keys);

// The ticket a verified payload names, unexpired at nowMs; undefined for a malformed claim.
const ticketAt = (payload: Buffer, nowMs: number): OwnerTicket | undefined => {
    try {
        const parsed = JSON.parse(payload.toString("utf8")) as { sub?: unknown; email?: unknown; iat?: unknown; exp?: unknown };
        if (
            typeof parsed.sub !== "string" ||
            !SANDBOX_ID.test(parsed.sub) ||
            typeof parsed.email !== "string" ||
            parsed.email === "" ||
            typeof parsed.iat !== "number" ||
            typeof parsed.exp !== "number"
        ) {
            return undefined;
        }
        if (parsed.exp * 1000 <= nowMs) {
            return undefined;
        }
        return { sandboxId: parsed.sub, email: parsed.email, issuedAt: parsed.iat, expiresAt: parsed.exp };
    } catch {
        // allow(silent-catch): a payload that is not JSON is a malformed claim, said as undefined.
        return undefined;
    }
};

// Verifies a ticket against the platform's public key at nowMs; undefined for any way of being invalid (wrong prefix,
// bad signature, malformed claim, expired). The caller checks sandboxId and email against its own facts. Version 1 only:
// `ot2` is verifyOwnerTicketPq's.
export const verifyOwnerTicket = (publicKeyPem: string, token: string, nowMs: number): OwnerTicket | undefined => {
    const parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== TICKET_PREFIX) {
        return undefined;
    }
    try {
        const payload = Buffer.from(parts[1] as string, "base64url");
        const signature = Buffer.from(parts[2] as string, "base64url");
        // allow(crypto-primitives): ot1 is read until an announce answer hands the daemon the platform's hybrid key (refusesClassical)
        return edVerify(null, payload, createPublicKey(publicKeyPem), signature) ? ticketAt(payload, nowMs) : undefined;
    } catch {
        // allow(silent-catch): a key or signature that does not parse verifies nothing: the ticket is invalid, said as undefined.
        return undefined;
    }
};

// Verifies an `ot2` ticket against the platform's hsig/1 public key, with every check verifyOwnerTicket makes.
export const verifyOwnerTicketPq = (publicKey: HsigPublicKey, token: string, nowMs: number): OwnerTicket | undefined => {
    const payload = openHybridToken(TICKET_PREFIX_PQ, token, publicKey);
    return payload === undefined ? undefined : ticketAt(payload, nowMs);
};

// The platform's public signing key, derived not configured: one key, two readers, nothing to keep in sync.
export const publicKeyPemOf = (privateKeyPem: string): string =>
    createPublicKey(createPrivateKey(privateKeyPem)).export({ type: "spki", format: "pem" }) as string;
