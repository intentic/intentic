import { resolveAddress, type ResolvedAddress } from "@intentic/sandbox-contract/s2s";
import type { z } from "zod";
import { createPublicFetch, type Fetcher, hostProblem, txtOf } from "../net/public.js";
import { readBounded, TIMEOUT_MS } from "../server/transport.js";

/* HOW THIS SANDBOX REACHES ANOTHER ONE: its address resolved the way the s2s layer does (the `_intentic.<domain>` TXT
   record, then GET https://<host>/s2s/identity, verified), and JSON read from or posted to that sandbox's Network doors.
   Only public hosts (net/public.ts), so a stranger naming an address (a witness request, a guide result) cannot point
   this sandbox at its own network. One seam, so every caller is tested with a fake. */

type Json = z.core.util.JSONType;

export const DOOR_PREFIX = `/door/intentic.network`;
const BODY_LIMIT = 4 * 1024 * 1024;

export interface PeerAnswer {
    readonly status: number;
    readonly body: Json | undefined;
}

export interface PeerNet {
    readonly resolve: (address: string) => Promise<ResolvedAddress>;
    // GET https://<host><path>: the JSON answered, and its status (a 404 is an answer, not a failure).
    readonly get: (host: string, path: string, signal: AbortSignal) => Promise<PeerAnswer>;
    readonly post: (host: string, path: string, body: Json, signal: AbortSignal) => Promise<PeerAnswer>;
}

// The public-only transport by default (net/public.ts): a name that resolves private at the connect is refused there too.
export const createPeerNet = (fetcher: Fetcher = createPublicFetch()): PeerNet => {
    const call = async (host: string, path: string, init: RequestInit, signal: AbortSignal): Promise<PeerAnswer> => {
        const problem = await hostProblem(host, signal);
        if (problem !== undefined) {
            throw new Error(problem);
        }
        const scheme = process.env[`S2S_PRIVATE_HOSTS`] === `1` && /^(?:localhost|127\.)/u.test(host) ? `http` : `https`;
        const response = await fetcher(`${scheme}://${host}${path}`, { ...init, redirect: `error`, signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
        const text = await readBounded(response, BODY_LIMIT);
        let body: Json | undefined;
        try {
            body = text === `` ? undefined : JSON.parse(text);
        } catch {
            // allow(silent-catch): an answer that is not JSON is no answer to read; the caller sees the status alone
            body = undefined;
        }
        return { status: response.status, body };
    };
    return {
        resolve: (address) =>
            resolveAddress(address, {
                resolveTxt: txtOf,
                fetchIdentity: async (host) => {
                    try {
                        // allow(contract-paths): read from ANOTHER sandbox's host, which no typed client of this daemon reaches
                        const answer = await call(host, `/s2s/identity`, { method: `GET` }, AbortSignal.timeout(TIMEOUT_MS));
                        return answer.status === 200 && answer.body !== undefined ? { ok: true, body: answer.body } : { ok: false, status: answer.status, error: `HTTP ${answer.status}` };
                    } catch (error) {
                        return { ok: false, error: error instanceof Error ? error.message : `unreachable` };
                    }
                },
            }),
        get: (host, path, signal) => call(host, path, { method: `GET`, headers: { accept: `application/json` } }, signal),
        post: (host, path, body, signal) => call(host, path, { method: `POST`, headers: { "content-type": `application/json` }, body: JSON.stringify(body) }, signal),
    };
};
