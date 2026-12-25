import { z } from "zod";

// A SESSION THAT ONLY ITS OWN DEVICE CAN USE. A daemon session is a bearer token kept for a month, so before this a copy
// of it (a log, a backed-up browser profile's storage, a page's dump) was the session. A client that has a key now names
// its public half when it asks for the session, the daemon writes that key into the token, and from then on every request
// carries one more header: the time, a random value, and the key's signature over both and the token. The daemon takes
// each such proof once (its auth/proofs/session-proof.ts). The private half never leaves the device: a browser's is a
// WebCrypto key no script can read out, and nothing here can carry it.
//
// The idea is OAuth's DPoP (RFC 9449) with what this has no use for left out. The method and address are not signed: a
// proof is spent on arrival, and whoever could take one before it arrives is between the two and could change the rest of
// the request anyway. A session without a key still works and says so (`bound` absent), for a client from before this.

/** The header a bound session's requests prove their key in, beside `authorization`. */
export const SESSION_PROOF_HEADER = "x-intentic-proof";

/** The `reason` of a 401 for a bound session whose proof was missing, spent, badly timed or not its key's. It carries the
 *  daemon's own clock as `now`, which is what a client with a wrong one signs again by. */
export const SESSION_PROOF_REFUSED = "session-proof";

/** How far a proof's time may be from the daemon's. */
export const SESSION_PROOF_SKEW_MS = 90_000;

const coordinate = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** The public half of a device's key, as a JWK. A private member (`d`) is dropped by the parse, never kept. */
export const DeviceKeySchema = z.object({ kty: z.literal("EC"), crv: z.literal("P-256"), x: coordinate, y: coordinate });
export type DeviceKey = z.infer<typeof DeviceKeySchema>;

/** What the key signs, with ECDSA over SHA-256. */
export const sessionProofMessage = (token: string, at: number, nonce: string): string =>
    `intentic-session-proof/1\n${String(at)}\n${nonce}\n${token}`;

export interface SessionProof {
    /** Epoch ms, by the daemon's clock as the client last heard it. */
    readonly at: number;
    /** 16 random bytes, base64url: what makes each proof one the daemon has not seen. */
    readonly nonce: string;
    /** The signature's two numbers side by side (IEEE P1363, what WebCrypto makes), base64url. */
    readonly signature: string;
}

export const sessionProofHeader = (proof: SessionProof): string => `${String(proof.at)}.${proof.nonce}.${proof.signature}`;

const PROOF = /^(?<at>\d{1,15})\.(?<nonce>[A-Za-z0-9_-]{22})\.(?<signature>[A-Za-z0-9_-]{86})$/;

export const readSessionProof = (header: string | undefined): SessionProof | undefined => {
    const groups = header === undefined ? undefined : PROOF.exec(header)?.groups;
    return groups === undefined ? undefined : { at: Number(groups["at"]), nonce: groups["nonce"] ?? "", signature: groups["signature"] ?? "" };
};
