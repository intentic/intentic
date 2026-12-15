import { MUX_MAX_REQUEST_BODY, STREAM_MUX_PATH } from "@intentic/sandbox-contract/protocol/stream-mux";
import { shallowRef, watch } from "vue";
import { type MuxCall, type MuxSocket, refusedByMux, StreamMux } from "./streamMux";

/* THE WINDOW'S SOCKET, WHERE IT REACHES ITS SANDBOX OVER HTTP/1.1 (2026-12-15). Plain-HTTP loopback, and a WebKit engine
on the certified loopback name, give a page six connections to the daemon; each `/events` and `/agent/attach` held one
for its life and some 500 calls a minute queued on the rest, so a click waited behind a thumbnail and a chat's output
behind both. Where that is so (useEndpoint.ts says which address), the window opens ONE WebSocket to the daemon
(streamMux.ts; a browser's WebSockets come from a pool of their own, not the six) and every call `carriedFetch` is handed
rides it as a channel: the streams, and the JSON calls besides, each answered as soon as it is ready. While it is open the
streams are no longer rationed (streamBudget.ts reads `carriesStreams`). Uploads, downloads and whatever the daemon
declines (a door, a bulk transfer, another stream: it answers 421, remembered per route) go over HTTP as before, and so
does everything while the socket is not open: a daemon from before the socket, a socket that will not open, or the
moments it is redialling.

Rejected: batching calls into one POST over HTTP. Behind a POST the batch waits for its slowest call, or needs a framing of
its own to stream answers back, and a window must hold calls back to gather one, while a channel answers each call as it
is ready and gathers nothing. On the routes where the browser speaks HTTP/1.1 (both loopback) nothing stands between it
and netd to refuse an upgrade, so a daemon new enough to batch is new enough to take the socket. */

type Opens = (url: string) => MuxSocket;

// The socket the window holds, for the one daemon address it is aimed at.
interface Held {
    readonly base: string;
    readonly origin: string;
    mux: StreamMux | undefined;
    // Whether a socket to this address ever opened: one that did is redialled at once after a drop, and calls wait for it.
    everOpened: boolean;
    // Dials in a row that never opened, which push the next dial further off.
    failures: number;
    retry: ReturnType<typeof setTimeout> | undefined;
}

// allow(module-state): the window's one socket, for the address the window reaches its active sandbox on
let held: Held | undefined;
// The address whose socket is open now, as a ref, so a stream waiting for a permit hears the rationing lift.
// allow(module-state): see above
const openOn = shallowRef<string | undefined>(undefined);
// Bumped whenever the held socket opens, closes or is re-aimed, so whoever waits on it looks again.
// allow(module-state): see above
const moved = shallowRef(0);
// allow(module-state): how the window dials; a test's socket replaces the browser's
let opens: Opens | undefined;
// Calls carried since the window's last request report (app/perf/requestRate.ts).
// allow(module-state): one tally for the window
let carried = 0;

// A dropped socket that had opened is redialled on this ladder; one that never opened on the long one, since the daemon
// most likely has no socket at all and its hello will soon say so.
const REDIAL_MS = [250, 1_000, 2_000, 5_000];
const UNOPENED_MS = [15_000, 60_000, 5 * 60_000, 10 * 60_000];

const delayOf = (ladder: readonly number[], failures: number): number => ladder[Math.min(failures, ladder.length - 1)] ?? 0;

// Where the socket opens, on the daemon's own address: ws: beside http:, wss: beside https:.
const socketUrl = (base: string): string => {
    const url = new URL(STREAM_MUX_PATH, base);
    url.protocol = url.protocol === `https:` ? `wss:` : `ws:`;
    return url.toString();
};

const dial = (aimed: Held): void => {
    aimed.retry = undefined;
    const open = opens ?? (globalThis.WebSocket === undefined ? undefined : (url: string): MuxSocket => new WebSocket(url));
    if (open === undefined) {
        return;
    }
    const mux = new StreamMux(open(socketUrl(aimed.base)));
    aimed.mux = mux;
    void mux.ready.then((opened) => {
        if (opened && held === aimed && aimed.mux === mux) {
            aimed.everOpened = true;
            aimed.failures = 0;
            openOn.value = aimed.base;
            moved.value += 1;
        }
    });
    mux.onClosed(() => {
        if (held !== aimed || aimed.mux !== mux) {
            return;
        }
        aimed.mux = undefined;
        if (openOn.value === aimed.base) {
            openOn.value = undefined;
        }
        const delay = aimed.everOpened ? delayOf(REDIAL_MS, aimed.failures) : delayOf(UNOPENED_MS, aimed.failures);
        aimed.failures += 1;
        // allow(product-polling): a dropped socket comes back only by dialling again, since nothing announces that the daemon can be reached; each failure waits longer (REDIAL_MS, UNOPENED_MS), and the calls meanwhile go over HTTP.
        aimed.retry = setTimeout(() => dial(aimed), delay);
        moved.value += 1;
    });
};

const release = (aimed: Held | undefined): void => {
    if (aimed === undefined) {
        return;
    }
    clearTimeout(aimed.retry);
    aimed.retry = undefined;
    const { mux } = aimed;
    aimed.mux = undefined;
    mux?.close();
};

// Holds a socket for `base`, or none.
const aim = (base: string | undefined): void => {
    if (held?.base === base) {
        return;
    }
    const before = held;
    held = base === undefined ? undefined : { base, origin: new URL(base).origin, mux: undefined, everOpened: false, failures: 0, retry: undefined };
    openOn.value = undefined;
    // Another address may be another daemon's build, which carries what this one declined.
    refused.clear();
    release(before);
    if (held !== undefined) {
        dial(held);
    }
    moved.value += 1;
};

/** Keeps the window's socket aimed at whatever address `wanted` answers (one the browser does not multiplex to), and
 *  none while it answers undefined. Read in a watch, so it is re-aimed the moment the address or its protocol changes. */
export const driveStreamMux = (wanted: () => string | undefined, open?: Opens): (() => void) => {
    opens = open;
    return watch(wanted, aim, { immediate: true, flush: `sync` });
};

/** Whether the window's socket to `base` is open, so the streams aimed there are carried on it; reactive. */
export const carriesStreams = (base: string | undefined): boolean => base !== undefined && openOn.value === base;

// Whether a socket to `base` is on its way: dialling now, or redialling soon after a drop of one that had opened.
const onItsWay = (base: string | undefined): Held | undefined => {
    if (held === undefined || held.base !== base || openOn.value === base) {
        return undefined;
    }
    return held.mux?.state === `opening` || (held.everOpened && held.retry !== undefined) ? held : undefined;
};

// How long a stream waits for a socket on its way rather than take one of HTTP/1.1's six for its life: a moment for a
// first dial (loopback answers in milliseconds), longer for a socket that dropped, since the daemon behind it is most
// likely restarting and every stream will be back on the socket once it is up.
const FIRST_DIAL_WAIT_MS = 2_000;
const REDIAL_WAIT_MS = 10_000;
// How long an ordinary call waits for a socket being dialled, which is all it ever waits for.
const CALL_WAIT_MS = 1_500;

const until = (ms: number, signal: AbortSignal | undefined, done: () => boolean): Promise<void> =>
    new Promise((resolve) => {
        if (done() || signal?.aborted === true) {
            resolve();
            return;
        }
        const finish = (): void => {
            clearTimeout(timer);
            stop();
            signal?.removeEventListener(`abort`, finish);
            resolve();
        };
        const timer = setTimeout(finish, ms);
        const stop = watch(
            () => moved.value,
            () => {
                if (done()) {
                    finish();
                }
            },
            { flush: `sync` },
        );
        signal?.addEventListener(`abort`, finish, { once: true });
    });

/** Waits, at most a moment, for a socket to `base` that is on its way, so a stream asking now is carried on it. */
export const muxSettled = (base: string | undefined, signal?: AbortSignal): Promise<void> | undefined => {
    const coming = onItsWay(base);
    if (coming === undefined) {
        return undefined;
    }
    return until(coming.everOpened ? REDIAL_WAIT_MS : FIRST_DIAL_WAIT_MS, signal, () => onItsWay(base) === undefined);
};

/** The calls carried since this was last asked, which the window's request report says beside its total. */
export const takeCarriedCount = (): number => {
    const count = carried;
    carried = 0;
    return count;
};

// Routes the daemon declined to carry, by `METHOD /path`; sent straight over HTTP after. Bounded: a route's path holds an
// id, and a window asks for many.
const REFUSED_ROOM = 512;
// allow(module-state): see above; forgotten with the socket's address
const refused = new Set<string>();

const METHODS: ReadonlySet<string> = new Set([`GET`, `POST`, `PUT`, `DELETE`]);
const isCarriedMethod = (method: string): method is MuxCall[`method`] => METHODS.has(method);

// A body this carries: none, or JSON or text the caller said it is. Anything else (a file, a form, a stream) and anything
// unlabelled goes over HTTP.
const TEXT_BODY = /^(?:application\/(?:[\w.+-]+\+)?json|text\/plain)\b/iu;

const routeKey = (method: string, url: URL): string => `${method} ${url.pathname}`;

// The call as a channel opens it, or undefined for one that goes over HTTP.
const callOf = async (request: Request, aimed: Held): Promise<MuxCall | undefined> => {
    const url = new URL(request.url);
    const { method } = request;
    if (url.origin !== aimed.origin || !isCarriedMethod(method) || refused.has(routeKey(method, url))) {
        return undefined;
    }
    let body: string | undefined;
    if (method !== `GET` && request.body !== null) {
        if (!TEXT_BODY.test(request.headers.get(`content-type`) ?? ``)) {
            return undefined;
        }
        body = await request.clone().text();
        if (body.length > MUX_MAX_REQUEST_BODY) {
            return undefined;
        }
    }
    const path = `${url.pathname}${url.search}`;
    const headers = [...request.headers.entries()];
    return body === undefined ? { method, path, headers, signal: request.signal } : { method, path, headers, body, signal: request.signal };
};

// The socket for `request`'s origin, once it is open (waiting a moment for one being dialled); undefined sends it over HTTP.
const openFor = async (request: Request, aimed: Held): Promise<StreamMux | undefined> => {
    if (aimed.mux?.state === `opening`) {
        await until(CALL_WAIT_MS, request.signal, () => aimed.mux?.state !== `opening`);
    }
    return held === aimed && aimed.mux?.state === `open` ? aimed.mux : undefined;
};

// A call that rode the socket, or went over HTTP after all.
const carry = async (request: Request, aimed: Held): Promise<Response> => {
    const mux = await openFor(request, aimed);
    const call = mux === undefined ? undefined : await callOf(request, aimed);
    if (mux === undefined || call === undefined) {
        return globalThis.fetch(request);
    }
    const answer = await mux.carry(call);
    if (!refusedByMux(answer)) {
        carried += 1;
        return answer;
    }
    // allow(silent-catch): the daemon's refusal says only where to send the call instead.
    await answer.body?.cancel().catch(() => undefined);
    if (refused.size >= REFUSED_ROOM) {
        refused.clear();
    }
    refused.add(routeKey(request.method, new URL(request.url)));
    return globalThis.fetch(request);
};

/** fetch, for a call to the daemon: on the window's socket where one is open to its address and the call rides it, over
 *  HTTP otherwise. Either way the caller gets its own Response or its own error, as fetch would answer them. Where the
 *  window holds no socket to that address it is fetch itself, called at once. */
export const carriedFetch = (request: Request): Promise<Response> => {
    const aimed = held;
    if (aimed?.mux === undefined || new URL(request.url).origin !== aimed.origin) {
        return globalThis.fetch(request);
    }
    return carry(request, aimed);
};

/** Test seam: what a reload forgets, the socket and everything learned of it. */
export const resetStreamMux = (): void => {
    release(held);
    held = undefined;
    openOn.value = undefined;
    moved.value = 0;
    opens = undefined;
    carried = 0;
    refused.clear();
};
