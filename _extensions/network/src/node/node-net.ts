import type { ResolvedAddress } from "@intentic/sandbox-contract/s2s";
import { z } from "zod";
import { createPublicFetch, type Fetcher, hostProblem } from "../net/public.js";
import { createPeerNet, type PeerAnswer } from "../peers/net.js";
import { readBounded, TIMEOUT_MS } from "../server/transport.js";

/* HOW THE NODE REACHES ANOTHER HOLDER: addresses resolved as peers/net.ts resolves them (the s2s way), JSON read from the
   other holder's doors, and a delivery posted. Only public hosts, through the same guard and transport as every other
   read of an address that came out of network data (net/public.ts): a shelter a profile lists is such an address too.
   One seam, so the two-node suites run every end in one process. */

type Json = z.core.util.JSONType;

const BODY_LIMIT = 4 * 1024 * 1024;
const RETRY_AFTER_MAX_S = 7 * 24 * 60 * 60;

// A POST's answer, with how long the other end asked to be left alone (Retry-After, in ms) when it said.
export interface PostAnswer extends PeerAnswer {
    readonly retryAfterMs?: number | undefined;
}

export interface NodeNet {
    readonly resolve: (address: string) => Promise<ResolvedAddress>;
    // GET https://<host><path>: the JSON answered and its status (a 404 is an answer, not a failure).
    readonly get: (host: string, path: string, signal: AbortSignal) => Promise<PeerAnswer>;
    readonly post: (host: string, path: string, body: Json, signal: AbortSignal) => Promise<PostAnswer>;
}

// Retry-After as seconds or an HTTP date, in ms from `now`; undefined when absent or unreadable.
export const retryAfterOf = (value: string | null, now: number): number | undefined => {
    if (value === null || value.trim() === ``) {
        return undefined;
    }
    const seconds = /^\d{1,9}$/u.test(value.trim()) ? Number(value.trim()) : (Date.parse(value) - now) / 1000;
    return Number.isFinite(seconds) ? Math.round(Math.min(Math.max(seconds, 0), RETRY_AFTER_MAX_S) * 1000) : undefined;
};

// A body as JSON, or undefined: a refusal from a proxy in front of a holder may be a page of HTML.
const jsonOf = (text: string): Json | undefined => {
    if (text === ``) {
        return undefined;
    }
    try {
        return z.json().parse(JSON.parse(text));
    } catch {
        // allow(silent-catch): an answer that is not JSON carries no body to read; its status still says what happened
        return undefined;
    }
};

export const createNodeNet = (fetcher: Fetcher = createPublicFetch()): NodeNet => {
    const peers = createPeerNet(fetcher);
    return {
        resolve: peers.resolve,
        get: peers.get,
        post: async (host, path, body, signal) => {
            const problem = await hostProblem(host, signal);
            if (problem !== undefined) {
                throw new Error(problem);
            }
            const scheme = process.env[`S2S_PRIVATE_HOSTS`] === `1` && /^(?:localhost|127\.)/u.test(host) ? `http` : `https`;
            const response = await fetcher(`${scheme}://${host}${path}`, {
                method: `POST`,
                headers: { "content-type": `application/json`, accept: `application/json` },
                body: JSON.stringify(body),
                redirect: `error`,
                signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
            });
            const text = await readBounded(response, BODY_LIMIT);
            return { status: response.status, body: jsonOf(text), retryAfterMs: retryAfterOf(response.headers.get(`retry-after`), Date.now()) };
        },
    };
};
