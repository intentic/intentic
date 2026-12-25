import { MUX_MAX_REQUEST_BODY } from "@intentic/sandbox-contract/protocol/stream-mux";
import { createMuxSession, MUX_LIMITS, type MuxLimits, type MuxOpen, type MuxSession, type MuxWire } from "@intentic/sandbox-contract/protocol/stream-mux-session";

/* THE ONE SOCKET A WINDOW'S EVENT STREAM AND READS RIDE (the contract's protocol/stream-mux.ts). An engine opens six
connections to an address for every page the app shows from it, and each page holds its event stream for its whole life:
the seventh window, or tab of the browser's, waited for good (2026-12-25). A socket is outside that count. Nothing on it
opens without a bearer: each call is `fetch`'s own, which looks at it as at any other. */

/** What a socket is for as long as it stands: the upgrade it opened with, and its calls. */
export interface WindowSocket {
    readonly origin: string;
    readonly host: string;
    session: MuxSession | undefined;
    // Told once what was sent has left, or could not.
    readonly leaving: (() => void)[];
}

export const windowSocketOf = (request: Request): WindowSocket => ({
    origin: request.headers.get(`origin`) ?? ``,
    host: request.headers.get(`host`) ?? ``,
    session: undefined,
    leaving: [],
});

// What a call may not say for itself: where it comes from is the socket's.
const requestOf = ({ origin, host }: WindowSocket, open: MuxOpen, signal: AbortSignal): Request => {
    const headers = new Headers(open.headers);
    headers.set(`origin`, origin);
    headers.set(`host`, host);
    const body = open.method === `GET` ? null : (open.body ?? null);
    return new Request(new URL(open.path, `http://${host}`), { method: open.method, headers, body, signal });
};

type Socket = Bun.ServerWebSocket<WindowSocket>;

// Bun answers what became of a frame at once: sent, dropped, or kept (-1) until the socket has room, which it says later.
const KEPT = -1;

const wireOf = (socket: Socket): MuxWire => ({
    send: (frame, sent) => {
        if (socket.send(frame) === KEPT) {
            socket.data.leaving.push(sent);
        } else {
            sent();
        }
    },
    buffered: () => socket.getBufferedAmount(),
    close: (code, reason) => socket.close(code, reason),
});

const allLeft = ({ data }: Socket): void => {
    for (const sent of data.leaving.splice(0)) {
        sent();
    }
};

/** Bun's handlers for a window's socket, each call on it answered by `answer`. */
export const windowSockets = (answer: (request: Request) => Promise<Response>, limits: MuxLimits = MUX_LIMITS): Bun.WebSocketHandler<WindowSocket> => ({
    // A call's longest body as JSON, each of its bytes escaped, and its headers.
    maxPayloadLength: 8 * MUX_MAX_REQUEST_BODY,
    open: (socket) => {
        socket.data.session = createMuxSession((open, signal) => answer(requestOf(socket.data, open, signal)), wireOf(socket), limits);
    },
    message: ({ data }, message) => {
        if (typeof message === `string`) {
            data.session?.receive(message);
        }
    },
    drain: allLeft,
    close: (socket) => {
        socket.data.session?.closed();
        allLeft(socket);
    },
});
