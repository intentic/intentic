import { createHash, randomInt } from "node:crypto";

/* ONE-TIME SIGN-IN CODES (2026-12-18). With the platform down, the owner's other devices have no way to sign in to a
sandbox that runs on another computer: Google's sign-in is registered to the app's origins, passkeys are bound to it, and
the email code is the platform's to send. The machine that runs the sandbox can still say who its owner is (host-session.ts),
so `ic sandbox code` has the daemon mint a code over that machine's own session, and the owner types it into the sandbox's
own editor on the other device (`POST /system/session/code`), which becomes their session there (`host-code`).

A code is ten characters of Crockford's base32 (50 bits), lives ten minutes, opens one session, and is held only in this
process, as its digest: a restart forgets every code, which costs nothing since a new one takes a second. Typing is
throttled for everyone at once, ten tries at a go and one more every six seconds, so across a code's ten minutes a
stranger guessing through the public address gets about a hundred tries at a space of 2^50. */

// Crockford's base32: no I, L, O or U, so a code read off one screen and typed on another survives the reading.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 10;
const CODE_TTL_MS = 10 * 60 * 1000;
// More than one may be waiting (a code made on two machines' terminals), never many: the oldest goes first.
const MAX_HELD = 5;
const TRIES_AT_ONCE = 10;
const ONE_TRY_EVERY_MS = 6000;

export interface MintedCode {
    readonly code: string;
    readonly expiresAt: number;
    readonly email: string;
}

export type Redemption = { readonly kind: "signed-in"; readonly email: string } | { readonly kind: "refused" } | { readonly kind: "throttled" };

export interface SignInCodes {
    readonly mint: (email: string) => MintedCode;
    readonly redeem: (typed: string) => Redemption;
}

// The code as typed, as it was minted: case and separators dropped, and the letters Crockford reads as digits read so.
export const normalizeCode = (typed: string): string =>
    typed
        .toUpperCase()
        .replace(/[^0-9A-Z]/gu, "")
        .replaceAll("O", "0")
        .replace(/[IL]/gu, "1");

const digestOf = (code: string): string => createHash("sha256").update(code).digest("hex");

export const createSignInCodes = (now: () => number = Date.now, pick: (below: number) => number = randomInt): SignInCodes => {
    // By digest; a Map iterates oldest first.
    const held = new Map<string, { readonly email: string; readonly expiresAt: number }>();
    let tries = TRIES_AT_ONCE;
    let filledAt = now();

    const sweep = (at: number): void => {
        for (const [key, entry] of held) {
            if (entry.expiresAt <= at) {
                held.delete(key);
            }
        }
    };

    const tryNow = (at: number): boolean => {
        const earned = Math.floor((at - filledAt) / ONE_TRY_EVERY_MS);
        if (earned > 0) {
            tries = Math.min(TRIES_AT_ONCE, tries + earned);
            filledAt = tries === TRIES_AT_ONCE ? at : filledAt + earned * ONE_TRY_EVERY_MS;
        }
        if (tries === 0) {
            return false;
        }
        tries -= 1;
        return true;
    };

    return {
        mint: (email) => {
            const at = now();
            sweep(at);
            const code = Array.from({ length: CODE_LENGTH }, () => ALPHABET[pick(ALPHABET.length)]).join("");
            for (const key of held.keys()) {
                if (held.size < MAX_HELD) {
                    break;
                }
                held.delete(key);
            }
            const expiresAt = at + CODE_TTL_MS;
            held.set(digestOf(code), { email, expiresAt });
            return { code: `${code.slice(0, 5)}-${code.slice(5)}`, expiresAt, email };
        },
        redeem: (typed) => {
            const at = now();
            if (!tryNow(at)) {
                return { kind: "throttled" };
            }
            const code = normalizeCode(typed);
            if (code.length !== CODE_LENGTH) {
                return { kind: "refused" };
            }
            const key = digestOf(code);
            const entry = held.get(key);
            held.delete(key);
            return entry === undefined || entry.expiresAt <= at ? { kind: "refused" } : { kind: "signed-in", email: entry.email };
        },
    };
};
