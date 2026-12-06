import { sha256 } from "@noble/hashes/sha2.js";
import { z } from "zod";
import { canonicalBytes, HEX32, type Json, toHex } from "../bytes.js";
import { AtSchema, AuthorIdSchema, KeyIdSchema, NETWORK_PROTOCOL, type PayloadSigner, SIGN_PURPOSES, SigSchema, type SuiteVerifier, verifyPayload } from "../author-id.js";
import { keyInForce, type KeyLogState } from "../key-log.js";
import { fail, pass, type Verdict } from "../verdict.js";

/* WHO IS ASKING, for the two doors only an author may use (push to its shelter, pull its inbox). Atlas signs
   `method|ts|path` with a delegated key; here the request is a small statement signed by one of the author's device
   keys in force, `{ method, path, holder, author, signer, at, nonce, body }`, carried in the request's body beside what
   it asks:
   - `holder` is the holder it is for, so it cannot be replayed at another one;
   - `at` must be within REQUEST_WINDOW_MS of the holder's clock, and the holder remembers each `nonce` that long, so it
     cannot be replayed at the same one;
   - `body` is the SHA-256 of the rest of the request body's canonical JSON, so nothing in it can be swapped.

   Anyone may deliver into an inbox, so `deliver` asks for proof of work instead (hashcash over SHA-256, bound to the
   holder, the recipient and the envelope), at a difficulty the holder names in its catalog. */

export const REQUEST_WINDOW_MS = 5 * 60 * 1000;
// The door a request is for, relative to where the holder mounts its doors.
const DOOR_PATH = /^[a-z][a-z0-9/-]{0,63}$/u;

export const RequestSchema = z
    .object({
        v: z.literal(4),
        method: z.enum(["GET", "POST"]),
        path: z.string().regex(DOOR_PATH, "a door's path, relative to the mount"),
        holder: AuthorIdSchema.describe("The author id of the holder the request is for."),
        author: AuthorIdSchema,
        signer: KeyIdSchema,
        at: AtSchema,
        nonce: z.string().regex(/^[0-9a-f]{32}$/u, "128 random bits, hex"),
        body: z.string().regex(HEX32).describe("SHA-256 hex of the canonical JSON of the rest of the body."),
    })
    .catchall(z.json());
export type Request = z.infer<typeof RequestSchema>;
export const SignedRequestSchema = z.object({ request: RequestSchema, sig: SigSchema });
export type SignedRequest = z.infer<typeof SignedRequestSchema>;

export const bodyDigestOf = (rest: Json): string => toHex(sha256(canonicalBytes(rest)));

export interface RequestDraft {
    readonly method: Request["method"];
    readonly path: string;
    readonly holder: string;
    readonly author: string;
    readonly signer: string;
    readonly at: string;
    readonly nonce: string;
    // The rest of the body the request travels in.
    readonly rest: Json;
}

export const buildRequest = async (draft: RequestDraft, sign: PayloadSigner): Promise<SignedRequest> => {
    const { method, path, holder, author, signer, at, nonce, rest } = draft;
    const request: Request = { v: 4, method, path, holder, author, signer, at, nonce, body: bodyDigestOf(rest) };
    return { request, sig: await sign(SIGN_PURPOSES.request, request) };
};

export interface RequestExpectation {
    readonly method: Request["method"];
    readonly path: string;
    // This holder's own author id.
    readonly holder: string;
    // The rest of the body as received, without `request`.
    readonly rest: Json;
    // The holder's clock, epoch ms.
    readonly now: number;
    readonly windowMs?: number;
}

// Whether a request is the author's, for this door at this holder, now, over this body: the holder then checks it has not
// seen the nonce within the window.
export const checkRequest = (signed: SignedRequest, expect: RequestExpectation, state: KeyLogState, verify: SuiteVerifier): Verdict<Request> => {
    const { request } = signed;
    if (request.method !== expect.method || request.path !== expect.path || request.holder !== expect.holder) {
        return fail("the request was signed for another door or another holder");
    }
    if (request.author !== state.author) {
        return fail("the request names another author than the key log given");
    }
    if (Math.abs(expect.now - Date.parse(request.at)) > (expect.windowMs ?? REQUEST_WINDOW_MS)) {
        return fail("the request was signed outside the window this holder allows");
    }
    if (bodyDigestOf(expect.rest) !== request.body) {
        return fail("the request's body is not the one it signed");
    }
    const signer = keyInForce(state, request.signer);
    if (signer === undefined) {
        return fail("the request is signed by a key not in force");
    }
    return verifyPayload({ verify, suite: "hsig/1", publicKey: signer.key.hsig, purpose: SIGN_PURPOSES.request, payload: request, sig: signed.sig })
        ? pass(request)
        : fail("the request's signature does not verify");
};

// PROOF OF WORK. The work is a nonce for which SHA-256 over the canonical `{ pow, subject, nonce }` starts with `bits` zero
// bits; the subject names what it pays for, so it pays for nothing else.
export const POW_BITS_MAX = 32;
export const PowBitsSchema = z.number().int().min(0).max(POW_BITS_MAX);
export const PowSchema = z.object({ nonce: z.string().regex(/^[0-9a-f]{1,32}$/u) });
export type Pow = z.infer<typeof PowSchema>;

export const deliverySubject = (input: { readonly holder: string; readonly to: string; readonly id: string }): Json => ({ door: "deliver", holder: input.holder, to: input.to, id: input.id });
export const announceSubject = (input: { readonly holder: string; readonly url: string }): Json => ({ door: "announce", holder: input.holder, url: input.url });

const zeroBits = (bytes: Uint8Array): number => {
    let bits = 0;
    for (const byte of bytes) {
        if (byte === 0) {
            bits += 8;
            continue;
        }
        return bits + Math.clz32(byte) - 24;
    }
    return bits;
};
const powDigest = (subject: Json, nonce: string): Uint8Array => sha256(canonicalBytes({ pow: NETWORK_PROTOCOL, subject, nonce }));

export const checkPow = (subject: Json, pow: Pow, bits: number): boolean => zeroBits(powDigest(subject, pow.nonce)) >= bits;

// The first nonce, counting up, that does the work: about 2^bits hashes.
export const solvePow = (subject: Json, bits: number): Pow => {
    for (let counter = 0; ; counter++) {
        const nonce = counter.toString(16);
        if (zeroBits(powDigest(subject, nonce)) >= bits) {
            return { nonce };
        }
    }
};
