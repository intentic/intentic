import type { NetdHeader } from "@intentic/sandbox-contract/netd-wire";
import { createMuxSession, MUX_LIMITS, type MuxLimits, type MuxOpen, type MuxSession, type MuxWire } from "@intentic/sandbox-contract/protocol/stream-mux-session";
import { forwardHeaders, REQUEST_REFRAMED } from "../forward-headers.js";

/* THE DAEMON'S SOCKET OF CHANNELS (the contract's protocol/stream-mux.ts, answered by its stream-mux-session.ts). Each
channel is a request handed to `dispatch`, which is the app's own `fetch`: the request passes the boot gate,
authentication, the tier floor, the audit, the route's own scope checks and its handler exactly as it would have over
HTTP, so a carried `/events` or `/agent/attach` is the HTTP route, replay cursor and turn proof included, and a carried
read is the read. What is the daemon's own is what a call may say for itself. */

/** The upgrade the socket opened with: each call is made to its origin, under what netd and the browser said of it. */
export interface MuxUpgrade {
    readonly url: string;
    readonly headers: Headers;
}

// What a call may not say for itself: how the browser reached the daemon is netd's word and the browser's, read off the
// upgrade (below); its cookies stay off every call, as they are off a cross-origin fetch; an answer comes back unencoded.
// The LAN door's mark (`ic sandbox code --lan`, read by auth/proofs/listener.ts as LAN_DOOR_HEADER, which this layer may not
// import; stream-mux.test.ts holds the two equal) rides with the listener's: a call carried by a socket that came through
// the door is no more local than the socket.
const FROM_UPGRADE: readonly string[] = [
    "x-intentic-listener" satisfies NetdHeader,
    "x-intentic-lan-door",
    "origin",
    "user-agent",
    "cf-connecting-ip",
    "x-forwarded-for",
];
const NETD_HEADERS: readonly NetdHeader[] = ["x-intentic-listener", "x-intentic-preview", "x-intentic-preview-unreachable", "x-intentic-runner-port"];
const DROPPED: readonly string[] = [...REQUEST_REFRAMED, ...NETD_HEADERS, ...FROM_UPGRADE, "cookie", "forwarded", "x-forwarded-host", "x-forwarded-proto"];

/** The call as the app receives it: the caller's own headers less what it may not say, and the upgrade's word for those. */
const muxRequest = (upgrade: MuxUpgrade, open: MuxOpen, signal: AbortSignal): Request => {
    const own = new Headers();
    for (const [name, value] of open.headers) {
        own.append(name, value);
    }
    const headers = forwardHeaders(own, DROPPED);
    for (const name of FROM_UPGRADE) {
        const value = upgrade.headers.get(name);
        if (value !== null) {
            headers.set(name, value);
        }
    }
    const body = open.method === "GET" ? null : (open.body ?? null);
    return new Request(new URL(open.path, upgrade.url), { method: open.method, headers, body, signal });
};

export const createDaemonMuxSession = (
    dispatch: (request: Request) => Promise<Response>,
    wire: MuxWire,
    upgrade: MuxUpgrade,
    limits: MuxLimits = MUX_LIMITS,
    mayBeRefused?: () => boolean,
): MuxSession => createMuxSession((open, signal) => dispatch(muxRequest(upgrade, open, signal)), wire, limits, mayBeRefused);
