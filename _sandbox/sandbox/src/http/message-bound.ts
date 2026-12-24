import type { WebSocket } from "ws";

/* HOW LONG A MESSAGE ONE SOCKET MAY SEND. ws takes one ceiling for a whole server (100 MiB, which a peer's file chunks and
screenshots need), but some doors open to anyone: a peer's socket is nobody's until its hello was checked, and a window's
socket of calls carries none that long. Under the one ceiling a stranger made the daemon hold and parse 100 MiB a frame,
for the 100 KiB that deflate makes of it. So such a socket is opened with a bound of its own, and one that proves whose it
is gets the server's back.

ws has no setting for one socket, so its own two are written: what reads the frames and what inflates them. A ws that
keeps them elsewhere leaves the server's ceiling in place, which peer-deflate.integration.test.ts would show. */

const MOST = "_maxPayload";
type Bounded = Record<typeof MOST, number>;

const isBounded = (part: unknown): part is Bounded => typeof part === "object" && part !== null && MOST in part && typeof part[MOST] === "number";

interface Internals {
    readonly _receiver?: unknown;
    readonly _extensions?: Readonly<Record<string, unknown>>;
}

const boundsOf = (socket: WebSocket): Bounded[] => {
    // SAFETY: both are looked at before they are used, and one that is not there is passed over.
    const internals = socket as unknown as Internals;
    return [internals["_receiver"], internals["_extensions"]?.["permessage-deflate"]].filter(isBounded);
};

const lifts = new WeakMap<object, () => void>();

/** Holds what `socket` sends to `most` bytes a message, inflated; a longer one closes it (1009). `over` hears once that the
 * bound was lifted, or that the socket closed under it. */
export const boundMessages = (socket: WebSocket, most: number, over: () => void = () => undefined): void => {
    const bounds = boundsOf(socket).map((part) => ({ part, before: part[MOST] }));
    for (const { part } of bounds) {
        part[MOST] = most;
    }
    lifts.set(socket, () => {
        for (const { part, before } of bounds) {
            part[MOST] = before;
        }
        over();
    });
    socket.once("close", () => liftBound(socket));
};

/** The server's own ceiling again, for a socket that has proven whose it is. */
export const liftBound = (socket: object | undefined): void => {
    if (socket !== undefined) {
        lifts.get(socket)?.();
        lifts.delete(socket);
    }
};
