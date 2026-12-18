import { upgradeWebSocket, type WebSocketLike } from "@hono/node-server";
import type { NetdHeader } from "@intentic/sandbox-contract/netd-wire";
import type { Context } from "hono";
import type { WSContext, WSMessageReceive } from "hono/ws";
import { WebSocket } from "ws";
import type { AppEnv } from "../../app-env.js";
import { allowedOriginsOf, desktopBundleOnLoopback, originAllowedBy, servedFromHere } from "../../auth/browser-origins.js";
import { listenerOf, throughLanDoor } from "../../auth/proofs/listener.js";
import type { Services } from "../../composition.js";
import { defineRawRoutes } from "../raw-route-server.js";
import { createMuxSession, type MuxSession, type MuxWire } from "./stream-mux.js";

// GET /system/mux: a window's one socket of channels (stream-mux.ts). A door, since a browser sends no bearer on an
// upgrade, and nothing on it opens without one: every channel is a call the app authenticates by its own headers.

// Whose pages may open the socket, and where a failed one is told.
export interface StreamMuxDeps {
    readonly config: Pick<Services["config"], "webOrigin"> & { readonly sandbox: Pick<Services["config"]["sandbox"], "publicUrl"> };
    readonly logger: Pick<Services["logger"], "debug">;
}

type Dispatch = (request: Request) => Promise<Response>;

// The app a socket's calls are made to, by the services it was built from. createApp binds it once the app exists, and
// the route reads it per socket, since a raw route's table is built from the services alone, before the app is.
const dispatchers = new WeakMap<StreamMuxDeps, Dispatch>();

/** Makes every channel of a socket built from `services` a call to `dispatch` (the app's own fetch). */
export const dispatchStreamMux = (services: StreamMuxDeps, dispatch: Dispatch): void => {
    dispatchers.set(services, dispatch);
};

const wireOf = (socket: WebSocket): MuxWire => ({
    send: (frame, sent) => socket.send(frame, { binary: !isTextFrame(frame) }, () => sent()),
    buffered: () => socket.bufferedAmount,
    close: (code, reason) => socket.close(code, reason),
});

const isTextFrame = (frame: string | Uint8Array): frame is string => typeof frame === "string";

// A message the browser sent as text; its socket sends no other kind.
const isText = (data: WSMessageReceive): data is string => typeof data === "string";

// The `ws` socket @hono/node-server's adapter upgraded (netd-door.ts builds the server on ws), which can say how much it
// has yet to send.
const upgradedByWs = (raw: WebSocketLike): raw is WebSocketLike & WebSocket => raw instanceof WebSocket;

// A preview host's exchange, which netd hands Node marked, is never the daemon's own door.
const PREVIEW_HEADER: NetdHeader = "x-intentic-preview";

export const streamMuxRawRoutes = defineRawRoutes((services: StreamMuxDeps) => {
    const originAllowed = originAllowedBy(allowedOriginsOf(services.config.webOrigin));
    const upgrade = upgradeWebSocket((c) => {
        let session: MuxSession | undefined;
        return {
            onOpen: (_event, ws: WSContext<WebSocketLike>) => {
                const dispatch = dispatchers.get(services);
                const { raw } = ws;
                if (dispatch === undefined || raw === undefined || !upgradedByWs(raw)) {
                    ws.close(1011, "this daemon carries no calls on a socket");
                    return;
                }
                session = createMuxSession(dispatch, wireOf(raw), { url: c.req.url, headers: c.req.raw.headers });
            },
            onMessage: (event) => {
                if (isText(event.data)) {
                    session?.receive(event.data);
                }
            },
            onClose: () => session?.closed(),
            onError: (event) => {
                services.logger.debug({ err: event }, "stream mux: the socket failed");
                session?.closed();
            },
        };
    });
    return {
        "GET /system/mux": async (c: Context<AppEnv>) => {
            // A browser names the page it opens a socket from, and nothing like CORS stands between a page and a socket:
            // a page of any other origin is refused here, as CORS would refuse it the answers. The editor's own copy is
            // served from this daemon's own address, which is admitted too (auth/browser-origins.ts).
            const origin = c.req.header("origin");
            const listener = listenerOf((name) => c.req.header(name));
            const header = (name: string): string | undefined => c.req.header(name);
            const here = { host: header("host"), listener, publicUrl: services.config.sandbox.publicUrl, lanDoor: throughLanDoor(header) };
            if (origin !== undefined && !originAllowed(origin) && !desktopBundleOnLoopback(origin, listener) && !servedFromHere(origin, here)) {
                return c.json({ error: "this page may not open the sandbox's socket" }, 403);
            }
            if (c.req.header(PREVIEW_HEADER) !== undefined) {
                return c.json({ error: "not found" }, 404);
            }
            // Nothing after it: a request that is no upgrade is answered here, never by a route further down.
            return (await upgrade(c, async () => undefined)) ?? c.json({ error: "a socket opens as a WebSocket" }, 426);
        },
    };
});
