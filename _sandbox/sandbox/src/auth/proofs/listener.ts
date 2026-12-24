import type { NetdHeader } from "@intentic/sandbox-contract/netd-wire";

/* WHICH WAY A REQUEST CAME IN. netd marks a request that arrived on the machine-published loopback port with its
listener header, valued `loopback`, and strips that header from everything arriving any other way (the tunnel, the
daemon's own port: netd proxy.blood `forwarded`). So the header is the one fact about a request's channel the daemon can
believe, and what a proof that only stands on one channel is checked against (proof-methods.ts). */

export const LISTENER_HEADER: NetdHeader = "x-intentic-listener";

// The value netd's listener header carries on the loopback port (netd-wire `LOOPBACK_LISTENER`).
export const LOOPBACK_LISTENER = "loopback";

// The value netd's listener header carries on a runner, for a request its parent's netd carried down the runner's uplink
// (netd-wire `PARENT_LISTENER`, 2026-11-23). It proves nothing about this machine: no proof is bound to it, and it is
// never `loopback`, so the host proof and the desktop bundle's origin stay the loopback port's alone. A runner runs
// without auth; what admitted the request is the parent's netd and its daemon's runner view ticket.
export const PARENT_LISTENER = "parent";

// The listener a request named, or undefined: any way in that is not netd's loopback port.
export type Listener = string | undefined;

/* A DOOR FROM THE LOCAL NETWORK (2026-12-18). `ic sandbox code --lan` opens a temporary door on the machine's LAN address
that forwards to the loopback port, so another device on that network reaches the sandbox with the platform and the edge
down. Those requests arrive on the loopback port but come from elsewhere, so the door marks every one with this header
and they are taken as any other way in: netd stamps no listener on them (proxy.blood `stamp_listener`), and this reads none
even if one were stamped. A request can only lose trust by carrying it, so nobody gains anything by forging it. */
export const LAN_DOOR_HEADER = "x-intentic-lan-door";

const listenerFrom = (header: (name: string) => string | undefined): Listener => (header(LAN_DOOR_HEADER) === undefined ? header(LISTENER_HEADER) : undefined);

export const listenerOf = (header: (name: string) => string | undefined): Listener => listenerFrom(header);

// The same, off a Fetch `Headers` (the oRPC handlers' context).
export const listenerIn = (headers: Headers): Listener => listenerFrom((name) => headers.get(name) ?? undefined);

// Whether a request came through that door: the editor's own copy it serves names the door's address as its origin.
export const throughLanDoor = (header: (name: string) => string | undefined): boolean => header(LAN_DOOR_HEADER) !== undefined;
