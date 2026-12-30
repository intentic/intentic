import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { watchQueue } from "@intentic/base/async";
import { escapeHtml } from "@intentic/base/escape";
import { LOOPBACK_CATCH_LONGEST_MS, type LoopbackCatch, type LoopbackCatchEvent } from "@intentic/sandbox-contract/schemas/loopback-catch";

// A sign-in's loopback redirect, caught on this machine (schemas/loopback-catch.ts in the contract). The provider sends
// the browser to http://localhost:<port>/<path>?code=…&state=…, the address a CLI running here would have listened on;
// this listens there instead, for the attempt's lifetime only, and hands every landing back up the stream. It checks
// nothing: the state and the PKCE verifier live in the sandbox, which alone can tell the sign-in from anything else on
// this machine that happens to hit the port. Loopback only, so nothing off this machine can reach it.

// The app's look with its tokens resolved by hand, as on every page a server of ours writes whole: Sunset, or Light for a
// reader whose system asks for it. The face is named and never fetched.
const STYLE =
    `:root{color-scheme:dark;--canvas:#090c15;--ink:#efe3cd;--muted:#b7a68d}` +
    `@media (prefers-color-scheme:light){:root{color-scheme:light;--canvas:#f5ede7;--ink:#29201a;--muted:#62564e}}` +
    `body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--canvas);color:var(--ink);font:15px/1.55 "Public Sans",ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased}` +
    `main{box-sizing:border-box;width:min(100%,28rem);padding:2rem 1.25rem;text-align:center;overflow-wrap:anywhere}` +
    `.lotus{display:block;width:2.25rem;height:2.25rem;margin:0 auto 1rem}` +
    `h1{margin:0 0 .5rem;font-size:1.25rem;line-height:1.3;font-weight:600;letter-spacing:-.012em;text-wrap:balance}` +
    `p{margin:0;color:var(--muted);text-wrap:pretty}`;

// The product's mark, the lotus as the editor draws it (_editor/ui AppBrand.vue).
const LOTUS =
    `<svg class="lotus" viewBox="0 -1.3 32 32" fill="#e07b27" aria-hidden="true">` +
    `<path d="M8.4 25.6c-3.2 0-5.6-1-7.2-3 3.6-1.2 6.6-.7 9 1.4z" opacity=".42"/>` +
    `<path d="M23.6 25.6c3.2 0 5.6-1 7.2-3-3.6-1.2-6.6-.7-9 1.4z" opacity=".42"/>` +
    `<path d="M16 9.5c2.1 3 3.2 5.7 3.2 8.1 0 2.2-1.1 4.1-3.2 5.6-2.1-1.5-3.2-3.4-3.2-5.6 0-2.4 1.1-5.1 3.2-8.1z" transform="rotate(-74 16 22.6)" opacity=".55"/>` +
    `<path d="M16 9.5c2.1 3 3.2 5.7 3.2 8.1 0 2.2-1.1 4.1-3.2 5.6-2.1-1.5-3.2-3.4-3.2-5.6 0-2.4 1.1-5.1 3.2-8.1z" transform="rotate(74 16 22.6)" opacity=".55"/>` +
    `<path d="M16 6.4c2.4 3.4 3.6 6.4 3.6 9.1 0 2.5-1.2 4.6-3.6 6.3-2.4-1.7-3.6-3.8-3.6-6.3 0-2.7 1.2-5.7 3.6-9.1z" transform="rotate(-39 16 21.7)" opacity=".78"/>` +
    `<path d="M16 6.4c2.4 3.4 3.6 6.4 3.6 9.1 0 2.5-1.2 4.6-3.6 6.3-2.4-1.7-3.6-3.8-3.6-6.3 0-2.7 1.2-5.7 3.6-9.1z" transform="rotate(39 16 21.7)" opacity=".78"/>` +
    `<path d="M16 3.4c2.8 4 4.2 7.5 4.2 10.6 0 2.9-1.4 5.4-4.2 7.3-2.8-1.9-4.2-4.4-4.2-7.3 0-3.1 1.4-6.6 4.2-10.6z"/>` +
    `</svg>`;

// What the tab shows once it lands: the sign-in is finishing in the sandbox, so the tab has nothing left to do.
const landedPage = (title: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Signed in to ${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head><body><main>${LOTUS}<h1>Signed in to ${escapeHtml(title)}</h1><p>Intentic is finishing the connection. You can close this tab and go back to it.</p></main></body></html>`;

// Binds one address; false with the reason when it cannot, never a throw, so a taken port is an answer rather than a
// broken stream.
const listen = (server: Server, port: number, address: string): Promise<{ ok: true } | { ok: false; code: string | undefined; message: string }> =>
    new Promise((resolve) => {
        const onError = (error: NodeJS.ErrnoException): void => resolve({ ok: false, code: error.code, message: error.message });
        server.once("error", onError);
        server.listen({ port, host: address, exclusive: true }, () => {
            server.off("error", onError);
            resolve({ ok: true });
        });
    });

type Bound = { readonly ok: true; readonly close: () => Promise<void> } | { readonly ok: false; readonly reason: string };

// How long a closing catch lets a connection still carrying its answer finish before cutting it. The sandbox ends the
// watch the moment a landing arrives, often within milliseconds of the page being written; cut then, the thank-you page
// can be lost on its way out, most of all through a relay such as WSL's localhost forwarding, and the tab dead-ends on
// a reset although the sign-in was caught.
const CLOSE_GRACE_MS = 2_000;

// 127.0.0.1 always; ::1 as well for a `localhost` redirect, since a browser may resolve that name to either and one
// that picks ::1 would otherwise dead-end on a machine where nothing else answers there. ::1 is best-effort: a machine
// without IPv6 loopback still catches on 127.0.0.1.
const bind = async (spec: LoopbackCatch, onRequest: (request: IncomingMessage, response: ServerResponse) => void): Promise<Bound> => {
    const addresses = spec.host === "localhost" ? ["127.0.0.1", "::1"] : ["127.0.0.1"];
    const servers: Server[] = [];
    const sockets = new Set<Socket>();
    // Stops accepting at once and drops idle keep-alive sockets (a browser's spare preconnect), but lets a connection
    // still sending its answer end by itself; whatever is left after the grace is cut, so the port is always released.
    const close = async (): Promise<void> => {
        const closed = Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
        for (const server of servers) {
            server.closeIdleConnections();
        }
        const grace = setTimeout(() => {
            for (const socket of sockets) {
                socket.destroy();
            }
        }, CLOSE_GRACE_MS);
        grace.unref();
        await closed;
        clearTimeout(grace);
    };
    for (const [index, address] of addresses.entries()) {
        const server = createServer(onRequest);
        server.on("connection", (socket) => {
            sockets.add(socket);
            socket.on("close", () => sockets.delete(socket));
        });
        const bound = await listen(server, spec.port, address);
        if (bound.ok) {
            servers.push(server);
            continue;
        }
        if (index === 0) {
            await close();
            return {
                ok: false,
                reason:
                    bound.code === "EADDRINUSE" ? `port ${spec.port} is already taken on this machine` : `could not listen on ${address}:${spec.port}: ${bound.message}`,
            };
        }
    }
    return { ok: true, close };
};

// The landing, as the address the browser asked for: rebuilt on the redirect's own host, so what the sandbox parses is
// exactly the URL the provider sent, whichever loopback address the browser happened to connect over.
const landingUrl = (spec: LoopbackCatch, request: IncomingMessage): URL => new URL(request.url ?? "/", `http://${spec.host}:${spec.port}`);

// Streams `listening`, then every landing on the path until the stream is dropped (the sandbox aborts once a landing
// completes the sign-in, or the attempt is cancelled) or the deadline passes. `busy` ends it at once.
export async function* catchLoopback(spec: LoopbackCatch, signal: AbortSignal | undefined, log: (message: string) => void): AsyncGenerator<LoopbackCatchEvent> {
    // However far away a sandbox asks it to watch until, a forgotten catch never holds a port longer than the contract's
    // cap.
    const watch = watchQueue<LoopbackCatchEvent>({ signal, until: spec.expiresAt, longestMs: LOOPBACK_CATCH_LONGEST_MS });
    const bound = await bind(spec, (request, response) => {
        const url = landingUrl(spec, request);
        if (request.method !== "GET" || url.pathname !== spec.path) {
            response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
            return;
        }
        watch.push({ type: "landed", url: url.toString() });
        // No referrer: the address carries the grant, and nothing this page links to needs it. The connection closes
        // once the page is sent, so a catch that ends right after never has a kept-alive socket to wait for.
        response
            .writeHead(200, {
                "content-type": "text/html; charset=utf-8",
                "cache-control": "no-store",
                "referrer-policy": "no-referrer",
                connection: "close",
            })
            .end(landedPage(spec.title));
    });
    if (!bound.ok) {
        log(`could not watch for the ${spec.title} sign-in: ${bound.reason}`);
        yield { type: "busy", reason: bound.reason };
        return;
    }
    log(`watching ${spec.host}:${spec.port}${spec.path} for the ${spec.title} sign-in`);
    try {
        yield { type: "listening" };
        yield* watch.drain();
    } finally {
        await bound.close();
        log(`stopped watching ${spec.host}:${spec.port} for the ${spec.title} sign-in`);
    }
}
