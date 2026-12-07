import http2, { type ClientHttp2Session, type ClientHttp2Stream, type IncomingHttpHeaders, type OutgoingHttpHeaders } from "node:http2";
import { Readable } from "node:stream";
import { startPeriodic } from "@intentic/base/async";
import { webStream } from "@intentic/base/web-stream";
import { forwardHeaders } from "../http/forward-headers.js";
import type { S2sFetch } from "./messages/outbox.js";

// ONE WARM HTTP/2 CONNECTION PER HOST another sandbox answers on: what every request to a contact goes over (a message
// and its receipt, an identity fetch, a call), so a chat's next message costs one round trip to the edge rather than a
// TCP and TLS handshake first. Node's fetch keeps a connection about four seconds, shorter than the pause between two
// messages, so each one paid 250-450 ms where a kept connection answers in about 70 (2026-12-07, measured to
// *.sbx.intentic.dev). A kept connection is pinged every half minute, which holds a NAT's mapping open and finds one that
// died quietly before a message waits on it, and closed after ten minutes unused.
//
// Only https with redirects refused (every s2s request is that) goes over one: anything else, a host whose TLS will not
// speak h2 (held for a while, then tried again), and a connection that cannot open go by the plain fetch this wraps, so
// the worst this does is what was done before it. A request is sent again on a fresh connection only when HTTP/2 says
// the far side never took it (the kept one had closed, or refused the stream unread); one that may have been taken is
// answered as fetch answers a failure, since a call need not be safe to repeat.

const IDLE_MS = 10 * 60 * 1000;
const PING_MS = 30_000;
const PING_ANSWER_MS = 10_000;
const CONNECT_MS = 10_000;
const FETCH_HOLD_MS = 5 * 60 * 1000;

// The statuses whose answer has no body.
const NO_BODY: ReadonlySet<number> = new Set([204, 205, 304]);
// Beside the hop-by-hop headers HTTP/2 refuses: the host, which `:authority` says, and the length, set from the body.
const REFRAMED = ["host", "content-length"];

export interface H2PoolOptions {
    // Opens a session to an origin; a test's reaches a cleartext server.
    readonly connect?: (origin: string) => ClientHttp2Session;
    // Which URLs go over a kept connection; https alone by default.
    readonly kept?: (url: URL) => boolean;
    readonly now?: () => number;
    readonly pingMs?: number;
    readonly idleMs?: number;
}

export interface H2Pool {
    readonly fetch: S2sFetch;
    // Opens the connection to a URL's origin ahead of a request, when none is kept.
    readonly warm: (url: string) => void;
    // How many connections are kept or opening, for a test.
    readonly size: () => number;
    readonly close: () => void;
}

interface Kept {
    readonly session: ClientHttp2Session;
    // Requests in flight on it, and when the last one started or ended.
    active: number;
    lastUsed: number;
}

// A request HTTP/2 says the far side never took: safe to send again on a fresh connection.
class Unsent extends Error {}

const headersOf = (answered: IncomingHttpHeaders): Headers => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(answered)) {
        if (!name.startsWith(":") && value !== undefined) {
            for (const each of [value].flat()) {
                headers.append(name, String(each));
            }
        }
    }
    return headers;
};

// The request's own headers as HTTP/2 sends them: its method and path, its headers less the hop-by-hop ones.
const outgoing = (request: Request, url: URL, body: Buffer | undefined): OutgoingHttpHeaders => {
    const headers: OutgoingHttpHeaders = { ":method": request.method, ":path": `${url.pathname}${url.search}` };
    forwardHeaders(request.headers, REFRAMED).forEach((value, name) => {
        headers[name] = value;
    });
    return body === undefined ? headers : { ...headers, "content-length": body.byteLength };
};

// The answer as fetch gives it: a redirect refused as a failure, a body streamed as it comes.
const answerOf = (stream: ClientHttp2Stream, request: Request, answer: IncomingHttpHeaders): Response | TypeError => {
    const status = Number(answer[":status"]);
    if (request.redirect === "error" && status >= 300 && status < 400) {
        stream.close(http2.constants.NGHTTP2_CANCEL);
        return new TypeError(`fetch failed: it redirected (${status}), and redirects are refused`);
    }
    if (NO_BODY.has(status) || request.method === "HEAD") {
        stream.resume();
        return new Response(null, { status, headers: headersOf(answer) });
    }
    return new Response(webStream<Uint8Array>(Readable.toWeb(stream)), { status, headers: headersOf(answer) });
};

/** One request on a kept connection, answered as fetch answers it. */
const requestOn = (kept: Kept, url: URL, request: Request, body: Buffer | undefined, now: () => number): Promise<Response> =>
    new Promise((resolve, reject) => {
        const { signal } = request;
        if (signal.aborted) {
            reject(signal.reason);
            return;
        }
        let stream: ClientHttp2Stream;
        try {
            stream = kept.session.request(outgoing(request, url, body), { endStream: body === undefined });
        } catch (error) {
            // A session that closed, or heard GOAWAY, since it was picked: nothing went out.
            reject(new Unsent("the kept connection had closed", { cause: error }));
            return;
        }
        // Held open while a request is in flight on it, as fetch holds its own; let go once idle (`stream` close).
        kept.active += 1;
        kept.lastUsed = now();
        kept.session.ref();
        let answered = false;
        const onAbort = (): void => {
            stream.close(http2.constants.NGHTTP2_CANCEL);
            reject(signal.reason);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        stream.once("response", (answer) => {
            answered = true;
            // Thrown in here it would be thrown inside http2's own emit: a status or header fetch cannot hold is a failure.
            try {
                const response = answerOf(stream, request, answer);
                return response instanceof Response ? resolve(response) : reject(response);
            } catch (error) {
                stream.close(http2.constants.NGHTTP2_CANCEL);
                return reject(new TypeError("fetch failed: the answer is no HTTP answer fetch can read", { cause: error }));
            }
        });
        stream.on("error", (error: Error) => {
            if (!answered) {
                reject(new TypeError("fetch failed", { cause: error }));
            }
        });
        stream.once("close", () => {
            kept.active -= 1;
            kept.lastUsed = now();
            if (kept.active === 0 && !kept.session.destroyed) {
                kept.session.unref();
            }
            signal.removeEventListener("abort", onAbort);
            if (!answered) {
                // REFUSED_STREAM promises the far side did nothing with it. A promise already settled ignores this.
                reject(
                    stream.rstCode === http2.constants.NGHTTP2_REFUSED_STREAM
                        ? new Unsent("the far side refused the stream unread")
                        : new TypeError(`fetch failed: the stream closed before an answer (${stream.rstCode})`),
                );
            }
        });
        if (body !== undefined) {
            stream.end(body);
        }
    });

// One ping, answered or not: a session that does not answer within PING_ANSWER_MS, or answers with an error, is ended.
const pinged = (session: ClientHttp2Session): Promise<void> =>
    new Promise((resolve) => {
        const late = setTimeout(() => {
            session.destroy();
            resolve();
        }, PING_ANSWER_MS);
        late.unref();
        const sent = session.ping((error) => {
            clearTimeout(late);
            if (error !== null) {
                session.destroy();
            }
            resolve();
        });
        if (!sent) {
            clearTimeout(late);
            resolve();
        }
    });

// Pinged while kept, ended when a ping goes unanswered or fails, closed once unused past `idleMs`; `gone` hears it end.
// A ping still waiting for its answer is never joined by another (startPeriodic skips the tick).
const tend = (kept: Kept, timing: { readonly pingMs: number; readonly idleMs: number; readonly now: () => number }, gone: () => void): void => {
    // allow(product-polling): an HTTP/2 PING keepalive, which is how a kept session to another sandbox learns its far end or a NAT dropped it; it ends with the session.
    const pings = startPeriodic({
        everyMs: timing.pingMs,
        run: async () => {
            if (kept.session.closed || kept.session.destroyed) {
                return;
            }
            if (kept.active === 0 && timing.now() - kept.lastUsed >= timing.idleMs) {
                gone();
                kept.session.close();
                return;
            }
            await pinged(kept.session);
        },
    });
    const ended = (): void => {
        pings.dispose();
        gone();
    };
    // A GOAWAY lets what is in flight finish; whatever comes next opens a fresh connection.
    kept.session.on("goaway", ended);
    kept.session.on("close", ended);
};

// A session to an origin, up, or undefined when it did not open within CONNECT_MS.
const opened = (connect: (origin: string) => ClientHttp2Session, origin: string, now: () => number): Promise<Kept | undefined> => {
    let session: ClientHttp2Session;
    try {
        session = connect(origin);
    } catch {
        // allow(silent-catch): an origin http2 cannot even start on goes by fetch, which says what is wrong with it.
        return Promise.resolve(undefined);
    }
    // Never thrown: an error ends the session, and its `close` is what is heard.
    session.on("error", () => undefined);
    return new Promise((resolve) => {
        const late = setTimeout(() => session.destroy(), CONNECT_MS);
        late.unref();
        session.once("connect", () => {
            clearTimeout(late);
            // Kept, a connection holds no process open; a request in flight on it does (requestOn).
            session.unref();
            resolve({ session, active: 0, lastUsed: now() });
        });
        session.once("close", () => {
            clearTimeout(late);
            resolve(undefined);
        });
    });
};

const abortable = async <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => {
    signal.throwIfAborted();
    return Promise.race([work, new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
};

/** The kept connections, and the plain fetch they fall back to. */
export const h2Pool = (fallback: S2sFetch, options: H2PoolOptions = {}): H2Pool => {
    const connect = options.connect ?? ((origin: string) => http2.connect(origin));
    const keptFor = options.kept ?? ((url: URL) => url.protocol === "https:");
    const timing = { now: options.now ?? Date.now, pingMs: options.pingMs ?? PING_MS, idleMs: options.idleMs ?? IDLE_MS };
    // Each origin's connection, while it opens and once it is up.
    const sessions = new Map<string, Promise<Kept | undefined>>();
    // Origins whose connection would not open, and until when they go by fetch.
    const fetchUntil = new Map<string, number>();

    const open = (origin: string): Promise<Kept | undefined> => {
        const opening = opened(connect, origin, timing.now);
        const forget = (): void => {
            if (sessions.get(origin) === opening) {
                sessions.delete(origin);
            }
        };
        sessions.set(origin, opening);
        void opening.then((kept) => {
            if (kept === undefined) {
                forget();
                fetchUntil.set(origin, timing.now() + FETCH_HOLD_MS);
            } else {
                tend(kept, timing, forget);
            }
        });
        return opening;
    };

    // The origin's kept connection, a fresh one when the kept one has ended since.
    const sessionFor = async (origin: string, signal: AbortSignal): Promise<Kept | undefined> => {
        const held = sessions.get(origin);
        const kept = await abortable(held ?? open(origin), signal);
        if (held !== undefined && (kept === undefined || kept.session.closed || kept.session.destroyed)) {
            sessions.delete(origin);
            return sessionFor(origin, signal);
        }
        return kept;
    };

    const goesByFetch = (url: URL, redirect: RequestRedirect): boolean =>
        !keptFor(url) || (redirect !== "error" && redirect !== "manual") || (fetchUntil.get(url.origin) ?? 0) > timing.now();

    // The request over the origin's kept connection, once more on a fresh one when the far side never took it; undefined
    // when no connection would open, for fetch to make.
    const overKept = async (url: URL, request: Request, body: Buffer | undefined, retried = false): Promise<Response | undefined> => {
        const kept = await sessionFor(url.origin, request.signal);
        if (kept === undefined) {
            return undefined;
        }
        try {
            return await requestOn(kept, url, request, body, timing.now);
        } catch (error) {
            if (!(error instanceof Unsent)) {
                throw error;
            }
            if (retried) {
                throw new TypeError("fetch failed", { cause: error });
            }
            kept.session.close();
            return overKept(url, request, body, true);
        }
    };

    return {
        fetch: async (input, init = {}) => {
            const url = new URL(input);
            // Read as fetch reads it: its method, its headers (a content type the body implies included), its body.
            const request = new Request(input, init);
            if (goesByFetch(url, request.redirect)) {
                return fallback(input, init);
            }
            const body = request.body === null ? undefined : Buffer.from(await request.arrayBuffer());
            return (await overKept(url, request, body)) ?? fallback(input, init);
        },
        warm: (input) => {
            const url = new URL(input);
            if (!goesByFetch(url, "error") && !sessions.has(url.origin)) {
                void open(url.origin);
            }
        },
        size: () => sessions.size,
        close: () => {
            for (const opening of sessions.values()) {
                void opening.then((kept) => kept?.session.close());
            }
            sessions.clear();
        },
    };
};
