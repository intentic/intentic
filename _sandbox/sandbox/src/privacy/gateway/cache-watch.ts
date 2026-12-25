import { opt } from "../../opt.js";
import { type CacheBreakTracker, laneOf, type PrefixReading, type StreamHints } from "./cache-breaks.js";
import { type CacheUsage, usageTap } from "./response-usage.js";

/* THE GATEWAY'S SIDE OF THE PROMPT-CACHE WATCH (cache-breaks.ts reads the requests): which requests are watched, the
   reading done once the request has gone so it never holds it up, and the reading recorded beside what the answer said
   it was charged for the cache. */

/** What the harness stamped on a request, read off its headers and the gateway session's conversation. */
const streamHintsOf = (headers: Headers, conversationId: string | undefined): StreamHints => ({
    conversationId,
    ...opt("session", headers.get("x-claude-code-session-id") ?? undefined),
    ...opt("agentId", headers.get("x-claude-code-agent-id") ?? undefined),
    ...opt("requestClass", headers.get("x-claude-code-request-class") ?? undefined),
});

/** The request read once the event loop is free: its bytes walked and compared after it has been sent, so the comparison
 *  never holds the request up. Undefined for bytes that are not a Messages request's JSON. */
const observeLater = (tracker: CacheBreakTracker, bytes: Uint8Array, hints: StreamHints, at: number): Promise<PrefixReading | undefined> =>
    new Promise((resolve) => {
        setImmediate(() => {
            try {
                resolve(tracker.observe(bytes, hints, at));
            } catch {
                // allow(silent-catch): bytes that are not JSON are the provider's to refuse; there is no prefix to read.
                resolve(undefined);
            }
        });
    });

// One request's reading with what its answer said: the line a record keeps.
export interface CacheBreakRecord {
    readonly at: number;
    readonly conversationId?: string | undefined;
    readonly reading: PrefixReading;
    readonly status: number;
    readonly usage?: CacheUsage | undefined;
}

// What the gateway watches the prompt cache with: the tracker, and where each request's reading goes once its answer
// has said what it was charged.
export interface CacheBreakWatch {
    readonly tracker: CacheBreakTracker;
    readonly record: (entry: CacheBreakRecord) => void;
}

/** The upstream's answer, read for its usage on the way through, and the request's reading recorded with it. */
const observedAnswer = (
    upstream: Response,
    watch: CacheBreakWatch,
    observed: Promise<PrefixReading | undefined>,
    request: { readonly at: number; readonly conversationId: string | undefined },
): Response => {
    const finish = (usage: CacheUsage | undefined): void => {
        void observed.then((reading) => {
            if (reading !== undefined) {
                watch.record({ ...request, reading, status: upstream.status, ...opt("usage", usage) });
            }
        });
    };
    if (upstream.body === null) {
        finish(undefined);
        return upstream;
    }
    return new Response(upstream.body.pipeThrough(usageTap(finish)), { status: upstream.status, statusText: upstream.statusText, headers: upstream.headers });
};

// One request the prompt cache is watched for, with all its reading needs.
export interface WatchedRequest {
    readonly watch: CacheBreakWatch;
    readonly bytes: Uint8Array;
    readonly hints: StreamHints;
    readonly at: number;
    readonly conversationId: string | undefined;
}

/** Whether the prompt cache is watched for a gateway request: a model call (not a token count) going to an Anthropic
 *  Messages endpoint with a body, while a watch is wired. */
export const cacheWatchOf = (
    watch: CacheBreakWatch | undefined,
    request: {
        readonly protocol: string | undefined;
        readonly method: string;
        readonly rest: string;
        readonly body: Uint8Array | undefined;
        readonly headers: Headers;
        readonly conversationId: string | undefined;
        readonly at: number;
    },
): WatchedRequest | undefined => {
    const { protocol, method, rest, body, headers, conversationId, at } = request;
    if (watch === undefined || body === undefined || protocol !== "anthropic" || method !== "POST" || rest.split("?", 1)[0] !== "/v1/messages") {
        return undefined;
    }
    return { watch, bytes: body, hints: streamHintsOf(headers, conversationId), at, conversationId };
};

/** Whether it is a request of a conversation's main loop, not an in-process helper's or a side request the harness names. */
export const isMainLoop = ({ hints }: WatchedRequest): boolean => laneOf(hints).lane === "main";

// The lane a refresh the gateway sent by itself is kept under, whose spend is on the ledger as its own row.
export const REFRESH_LANE = "keep-warm";

/** The watch for a refresh of a watched request's cache: compared in the same stream, so the turn's next request is read
 *  against it, and kept under a lane of its own. */
export const refreshWatch = (watched: WatchedRequest, bytes: Uint8Array, at: number): WatchedRequest => ({
    ...watched,
    bytes,
    at,
    watch: { ...watched.watch, record: (entry) => watched.watch.record({ ...entry, reading: { ...entry.reading, lane: REFRESH_LANE } }) },
});

/** The request sent upstream; a watched one is read once it is on its way, and recorded with what its answer was charged. */
export const watchedSend = async (send: typeof fetch, url: string, init: RequestInit, watched: WatchedRequest | undefined): Promise<Response> => {
    const sending = send(url, init);
    if (watched === undefined) {
        return sending;
    }
    const observed = observeLater(watched.watch.tracker, watched.bytes, watched.hints, watched.at);
    return observedAnswer(await sending, watched.watch, observed, { at: watched.at, conversationId: watched.conversationId });
};
