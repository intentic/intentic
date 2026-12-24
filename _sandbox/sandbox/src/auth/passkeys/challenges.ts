import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { BoundedMap } from "@intentic/base/held";
import { base64url } from "./webauthn.js";

/* THE CHALLENGE OF A PASSKEY CEREMONY, which names what it was issued for itself. The options route answers anyone, since
nobody is signed in when they sign in: kept in a list, challenges were a stranger's to push out, and two thousand calls
ended the sign-in a person was holding their finger to. So nothing is kept when one is issued. It carries its own end
and a digest of what it is for, under a tag only this process can make, and only one that a verified response has
answered is remembered, until it would have expired anyway. */

/** What a challenge is for: a sign-in or a registration, on one origin, and for whom where somebody is known. */
export interface Ceremony {
    readonly kind: "create" | "get";
    // Registration binds the challenge to the person registering; a response from anyone else is refused.
    readonly email?: string;
    readonly origin: string;
    readonly rpId: string;
}

export type Answered = "unknown" | "expired" | "elsewhere" | "good";

export interface Challenges {
    readonly issue: (ceremony: Ceremony) => string;
    /** Whether `challenge` was issued here for this ceremony and may still be answered. Spends nothing. */
    readonly read: (challenge: string, ceremony: Ceremony) => Answered;
    /** Takes it for a response that verified; false when another took it first. */
    readonly spend: (challenge: string) => boolean;
}

// Long enough for a phone to be found and a PIN typed; short enough that a leaked options body is inert by lunch.
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
// Each stands for a passkey that signed in or was added within the last five minutes.
const MOST_SPENT = 10_000;

const NONCE = 16;
const EXPIRES = 6;
const KIND = 1;
const ABOUT = 16;
const TAG = 16;
const SAID = NONCE + EXPIRES + KIND + ABOUT;

const aboutOf = (ceremony: Ceremony): Buffer =>
    createHash("sha256")
        .update(JSON.stringify([ceremony.email?.toLowerCase() ?? null, ceremony.origin, ceremony.rpId]))
        .digest()
        .subarray(0, ABOUT);

const kindByte = (kind: Ceremony["kind"]): number => (kind === "create" ? 1 : 2);

export const createChallenges = (now: () => number): Challenges => {
    const key = randomBytes(32);
    const tagOf = (said: Buffer): Buffer => createHmac("sha256", key).update(said).digest().subarray(0, TAG);
    const spent = new BoundedMap<string, number>(MOST_SPENT);

    return {
        issue: (ceremony) => {
            const said = Buffer.alloc(SAID);
            randomBytes(NONCE).copy(said, 0);
            said.writeUIntBE(now() + CHALLENGE_TTL_MS, NONCE, EXPIRES);
            said.writeUInt8(kindByte(ceremony.kind), NONCE + EXPIRES);
            aboutOf(ceremony).copy(said, NONCE + EXPIRES + KIND);
            return base64url.encode(Buffer.concat([said, tagOf(said)]));
        },
        read: (challenge, ceremony) => {
            const whole = base64url.decode(challenge);
            // Spelled any other way it is not the text that was issued, and `spend` would not know it again.
            if (whole.length !== SAID + TAG || base64url.encode(whole) !== challenge || spent.has(challenge)) {
                return "unknown";
            }
            const said = whole.subarray(0, SAID);
            if (!timingSafeEqual(whole.subarray(SAID), tagOf(said)) || said.readUInt8(NONCE + EXPIRES) !== kindByte(ceremony.kind)) {
                return "unknown";
            }
            if (said.readUIntBE(NONCE, EXPIRES) <= now()) {
                return "expired";
            }
            return said.subarray(NONCE + EXPIRES + KIND).equals(aboutOf(ceremony)) ? "good" : "elsewhere";
        },
        spend: (challenge) => {
            const at = now();
            for (const [taken, until] of spent) {
                if (until > at) {
                    break;
                }
                spent.delete(taken);
            }
            if (spent.has(challenge)) {
                return false;
            }
            spent.set(challenge, at + CHALLENGE_TTL_MS);
            return true;
        },
    };
};
