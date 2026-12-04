import { createHash } from "node:crypto";
import type { ResolvedAddress } from "@intentic/sandbox-contract/s2s";
import { z } from "zod";
import { createPublicFetch, type Fetcher, hostProblem } from "../net/public.js";
import { createPeerNet, DOOR_PREFIX, type PeerAnswer } from "../peers/net.js";
import { readBounded, TIMEOUT_MS } from "../server/transport.js";

/* HOW THE NODE REACHES ANOTHER ONE: addresses resolved as peers/net.ts resolves them (the s2s way), JSON read from the
   other node's v2 doors, and a notify posted with the proof of work its door asks for. Only public hosts, through the
   same guard and transport as every other read of an address that came out of network data (net/public.ts). One seam,
   so the two-node suite runs both ends in one process. */

type Json = z.core.util.JSONType;

export const V2_PREFIX = `${DOOR_PREFIX}/v2`;
const BODY_LIMIT = 4 * 1024 * 1024;
// What a sandbox's door reads a proof of work from, and where it hands out a challenge: the contract's
// PUBLIC_DOOR_POW_HEADER, PUBLIC_DOOR_POW_CALLER_HEADER and PUBLIC_DOOR_CHALLENGE_PARAM, spelled here since that subpath is
// not part of the wire an extension may import (extension-api's EXTENSION_WIRE).
const POW_HEADER = `x-intentic-pow`;
const POW_CALLER_HEADER = `x-intentic-pow-caller`;
const CHALLENGE_PARAM = `caller`;
// A challenge harder than this is a door asking more than a notify is worth: the notify goes without one, and is refused.
const DIFFICULTY_MAX = 22;

export interface NodeNet {
    readonly resolve: (address: string) => Promise<ResolvedAddress>;
    // GET https://<host><path>: the JSON answered and its status (a 404 is an answer, not a failure).
    readonly get: (host: string, path: string, signal: AbortSignal) => Promise<PeerAnswer>;
    readonly post: (host: string, path: string, body: Json, headers: Readonly<Record<string, string>>, signal: AbortSignal) => Promise<PeerAnswer>;
}

export const createNodeNet = (fetcher: Fetcher = createPublicFetch()): NodeNet => {
    const peers = createPeerNet(fetcher);
    return {
        resolve: peers.resolve,
        get: peers.get,
        post: async (host, path, body, headers, signal) => {
            const problem = await hostProblem(host, signal);
            if (problem !== undefined) {
                throw new Error(problem);
            }
            const scheme = process.env[`S2S_PRIVATE_HOSTS`] === `1` && /^(?:localhost|127\.)/u.test(host) ? `http` : `https`;
            const response = await fetcher(`${scheme}://${host}${path}`, {
                method: `POST`,
                headers: { ...headers, "content-type": `application/json`, accept: `application/json` },
                body: JSON.stringify(body),
                redirect: `error`,
                signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
            });
            const text = await readBounded(response, BODY_LIMIT);
            const parsed = z.json().safeParse(text === `` ? undefined : JSON.parse(text));
            return { status: response.status, body: parsed.success ? parsed.data : undefined };
        },
    };
};

const leadingZeroBits = (digest: Uint8Array): number => {
    let bits = 0;
    for (const byte of digest) {
        if (byte !== 0) {
            return bits + Math.clz32(byte) - 24;
        }
        bits += 8;
    }
    return bits;
};

// `<salt>:<nonce>` whose SHA-256 starts with `difficulty` zero bits, as the sandbox door checks it; undefined past the cap.
const solveChallenge = (salt: string, difficulty: number): string | undefined => {
    if (difficulty > DIFFICULTY_MAX) {
        return undefined;
    }
    for (let nonce = 0; nonce < 2 ** (difficulty + 6); nonce++) {
        if (leadingZeroBits(createHash(`sha256`).update(`${salt}:${nonce}`).digest()) >= difficulty) {
            return `${salt}:${nonce}`;
        }
    }
    return undefined;
};

const ChallengeSchema = z.object({ salt: z.string().min(1).max(512), difficulty: z.number().int().min(1).max(64) });

// POST v2/notify on another node, with the proof of work its door asks for when it asks (a door that asks none answers
// 404 for a challenge, and the notify goes without).
export const postNotify = async (net: NodeNet, host: string, body: { readonly from: string; readonly seq: number; readonly leaf: string }, signal: AbortSignal): Promise<PeerAnswer> => {
    const asked = await net.get(host, `${DOOR_PREFIX}/~challenge?${CHALLENGE_PARAM}=${encodeURIComponent(body.from)}`, signal);
    const challenge = asked.status === 200 ? ChallengeSchema.safeParse(asked.body) : undefined;
    const proof = challenge?.success === true ? solveChallenge(challenge.data.salt, challenge.data.difficulty) : undefined;
    const headers: Record<string, string> = proof === undefined ? {} : { [POW_HEADER]: proof, [POW_CALLER_HEADER]: body.from };
    return net.post(host, `${V2_PREFIX}/notify`, { ...body }, headers, signal);
};
