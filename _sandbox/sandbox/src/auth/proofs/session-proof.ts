import { createPublicKey, type KeyObject, verify } from "node:crypto";
import {
    type DeviceKey,
    readSessionProof,
    SESSION_PROOF_HEADER,
    SESSION_PROOF_REFUSED,
    SESSION_PROOF_SKEW_MS,
    sessionProofMessage,
} from "@intentic/sandbox-contract/policy/session-proof";
import { type Listener, listenerOf } from "./listener.js";

/* WHAT A REQUEST BRINGS BESIDE ITS BEARER, and the half of it a session bound to a device's key is checked against: a
proof that key signed for this request alone (sandbox-contract policy/session-proof.ts). Each is taken once. The bearer
gate takes it (app.ts); a route that asks about its caller again (../owner-gates.ts) shows the same one with `again`,
which stands only for a proof that gate has just taken, so asking twice needs no second proof and a captured one still
opens nothing. */

export interface Presented {
    // Which way the request came in (listener.ts), for a proof bound to one; absent is any but netd's loopback port.
    readonly listener?: Listener;
    // The session proof header, as sent.
    readonly proof?: string | undefined;
    // This request's proof was taken already, by the gate in front of the route that asks now.
    readonly again?: true;
}

export const presentedBy = (header: (name: string) => string | undefined): Presented => ({
    listener: listenerOf(header),
    proof: header(SESSION_PROOF_HEADER),
});

// The same, off a Fetch `Headers`, for a route behind the bearer gate.
export const presentedAgain = (headers: Headers): Presented => ({ ...presentedBy((name) => headers.get(name) ?? undefined), again: true });

/** A bound session without a good proof: answered 401 with the reason and this clock, so its own device signs again. */
export class SessionProofError extends Error {
    readonly reason = SESSION_PROOF_REFUSED;
}

export interface SessionProofs {
    // Throws SessionProofError unless `presented` carries a proof for `token` that `key` signed just now, not seen before.
    readonly check: (key: DeviceKey, token: string, presented: Presented) => void;
}

// How long a taken proof is remembered: past the last moment its time could still be good, and as long as a request may
// take to reach the last gate that asks about it again.
const REMEMBERED_MS = 10 * 60_000;
// Imported keys kept, one per device that is asking; the oldest goes first.
const KEYS_KEPT = 256;

export const createSessionProofs = (now: () => number = Date.now): SessionProofs => {
    // Nonces in the order they were taken, so the old ones are at the front.
    const taken = new Map<string, number>();
    const keys = new Map<string, KeyObject>();
    const imported = (key: DeviceKey): KeyObject => {
        const id = `${key.x}.${key.y}`;
        const held = keys.get(id) ?? createPublicKey({ key: { ...key }, format: "jwk" });
        keys.delete(id);
        keys.set(id, held);
        for (const oldest of keys.keys()) {
            if (keys.size <= KEYS_KEPT) {
                break;
            }
            keys.delete(oldest);
        }
        return held;
    };
    const signed = (key: DeviceKey, message: string, signature: string): boolean => {
        try {
            // allow(crypto-primitives): the browser holds this key where no script can read it, and ECDSA P-256 is what every browser keeps one for
            return verify("sha256", Buffer.from(message), { key: imported(key), dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
        } catch {
            // allow(silent-catch): a point that is not on the curve is no key, and signed nothing
            return false;
        }
    };
    const forget = (before: number): void => {
        for (const [nonce, at] of taken) {
            if (at > before) {
                return;
            }
            taken.delete(nonce);
        }
    };
    return {
        check: (key, token, presented) => {
            const proof = readSessionProof(presented.proof);
            if (proof === undefined) {
                throw new SessionProofError("this session answers only to requests its device signed");
            }
            const clock = now();
            forget(clock - REMEMBERED_MS);
            const id = `${key.x}.${proof.nonce}`;
            if (presented.again === true ? !taken.has(id) : taken.has(id)) {
                throw new SessionProofError("a session proof is taken once");
            }
            if (presented.again !== true && Math.abs(proof.at - clock) > SESSION_PROOF_SKEW_MS) {
                throw new SessionProofError("this session proof was not made just now");
            }
            if (!signed(key, sessionProofMessage(token, proof.at, proof.nonce), proof.signature)) {
                throw new SessionProofError("this session proof was not made by the session's device");
            }
            if (presented.again !== true) {
                taken.set(id, clock);
            }
        },
    };
};
