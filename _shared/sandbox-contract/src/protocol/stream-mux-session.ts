import { startPeriodic } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { sandboxRouteFor } from "../index.js";
import {
    MUX_FRAME_BYTES,
    MUX_MAX_CHANNELS,
    MUX_REFUSED_HEADER,
    MUX_TICK_MS,
    MuxClientMessageSchema,
    type MuxClientMessage,
    type MuxServerMessage,
    muxDataFrame,
} from "./stream-mux.js";

/* ONE BROWSER WINDOW'S SOCKET OF CHANNELS (stream-mux.ts), the answering half, for whoever serves this contract: a
sandbox's daemon, and the desktop app's file server. Each channel is a request handed to `call`, which answers it as it
would have over HTTP. What this adds is only the framing, and a bound on what a socket may make its server hold. */

/** The socket a session writes to (the `ws` socket, or a test's). */
export interface MuxWire {
    // Sends one frame; `sent` once it has left for the network, or could not.
    readonly send: (frame: string | Uint8Array, sent: () => void) => void;
    // Bytes handed to `send` that have not left yet.
    readonly buffered: () => number;
    readonly close: (code: number, reason: string) => void;
}

export interface MuxLimits {
    // Past this many bytes waiting to leave, no channel reads more of its answer until some have left.
    readonly highWaterBytes: number;
    // A socket over that mark this long has a reader that stopped reading: it is closed, and every call on it cancelled.
    readonly stallMs: number;
    readonly tickMs: number;
}

/* BACKPRESSURE. A channel reads the next chunk of its answer only while fewer than highWaterBytes wait to leave the
socket, so a tab that stops reading (frozen in the background, a main thread stuck in a long task) makes its server hold
at most that much plus one chunk per channel. Not reading is what an HTTP response does when its connection is full:
each stream's handler sees a reader that stopped and bounds what it keeps (`/events` cuts a connection that fell
MAX_BACKLOG_FRAMES behind). A socket still full after stallMs is closed, which ends every call on it as a dropped
connection, and the window dials again. */
export const MUX_LIMITS: MuxLimits = { highWaterBytes: 1024 * 1024, stallMs: 30_000, tickMs: MUX_TICK_MS };

// RFC 6455 close codes: a frame no client of this protocol sends, and a reader that stopped reading.
const PROTOCOL_ERROR = 1002;
const TRY_AGAIN_LATER = 1013;

// The two streams a socket carries. Every other streamed route (a camera's, a CI feed, an extension's) stays on HTTP,
// as do bulk transfers, doors (which check a credential of their own off the request) and routes netd answers itself.
const CARRIED_STREAMS: ReadonlySet<string> = new Set(["GET /events", "POST /agent/attach"]);

/** Why a call is not carried, or undefined when it is. */
const muxRefusal = (method: string, path: string): string | undefined => {
    if (!path.startsWith("/") || path.startsWith("//")) {
        return "not a path on this daemon";
    }
    const route = sandboxRouteFor(method, path);
    if (route === undefined) {
        return "no such route";
    }
    const { meta } = route;
    if (meta.auth === "door" || meta.netd === true || meta.lane === "bulk") {
        return "a door, a transfer or netd's own route goes over HTTP";
    }
    if (meta.stream === true && !CARRIED_STREAMS.has(`${route.method} ${route.path}`)) {
        return "only /events and /agent/attach stream here";
    }
    return undefined;
};

// What describes the connection an answer came on, or its body before it was framed here: no part of the answer.
// allow(primitive-tiers): what a handler in this process answered, passed on by no proxy; the contract cannot reach the daemon's forwardHeaders.
const NOT_CARRIED: readonly string[] = ["connection", "content-length", "keep-alive", "set-cookie", "te", "trailer", "transfer-encoding", "upgrade"];

const answerHeaders = (response: Response): [string, string][] => {
    const headers = new Headers(response.headers);
    for (const name of NOT_CARRIED) {
        headers.delete(name);
    }
    return [...headers.entries()];
};

/** A call as it came off the socket. */
export type MuxOpen = Extract<MuxClientMessage, { op: "open" }>;

const utf8 = new TextEncoder();

/** The socket's room for more, and the clock on a reader that stopped reading. */
interface Drain {
    readonly send: (frame: string | Uint8Array) => void;
    // Resolves once the socket has room for more; undefined while it has.
    readonly room: () => Promise<void> | undefined;
    readonly shut: () => void;
}

const drainOf = (wire: MuxWire, limits: MuxLimits, stalled: () => void): Drain => {
    let open = true;
    const waiters: (() => void)[] = [];
    let stall: ReturnType<typeof setTimeout> | undefined;
    const resumeAll = (): void => {
        clearTimeout(stall);
        stall = undefined;
        for (const resume of waiters.splice(0)) {
            resume();
        }
    };
    const wake = (): void => {
        if (!open || wire.buffered() <= limits.highWaterBytes) {
            resumeAll();
        }
    };
    return {
        send: (frame) => {
            if (open) {
                wire.send(frame, wake);
            }
        },
        room: () => {
            if (!open || wire.buffered() <= limits.highWaterBytes) {
                return undefined;
            }
            stall ??= setTimeout(stalled, limits.stallMs);
            return new Promise((resume) => waiters.push(resume));
        },
        shut: () => {
            open = false;
            resumeAll();
        },
    };
};

interface Channel {
    readonly id: number;
    readonly cancel: AbortController;
    reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
}

const cancelled = (channel: Channel): boolean => channel.cancel.signal.aborted;

const say = (drain: Drain, message: MuxServerMessage): void => drain.send(JSON.stringify(message));

// The answer's body, chunk by chunk and frame by frame, each frame only once the socket has room.
const pump = async (drain: Drain, channel: Channel, body: ReadableStream<Uint8Array>): Promise<void> => {
    const reader = body.getReader();
    channel.reader = reader;
    for (;;) {
        await drain.room();
        if (cancelled(channel)) {
            return;
        }
        const read = await reader.read();
        if (read.done) {
            return;
        }
        for (let at = 0; at < read.value.byteLength; at += MUX_FRAME_BYTES) {
            await (at > 0 ? drain.room() : undefined);
            if (cancelled(channel)) {
                return;
            }
            drain.send(muxDataFrame(channel.id, read.value.subarray(at, at + MUX_FRAME_BYTES)));
        }
    }
};

// One call, answered whole: its head, its body, its end, or an end saying where it broke.
const answer = async (drain: Drain, channel: Channel, response: () => Promise<Response>): Promise<void> => {
    const { id } = channel;
    try {
        const answered = await response();
        if (cancelled(channel)) {
            // allow(silent-catch): an answer nobody waits for any more is let go however its body ends.
            await answered.body?.cancel().catch(() => undefined);
            return;
        }
        say(drain, { op: "head", id, status: answered.status, headers: answerHeaders(answered) });
        if (answered.body !== null) {
            await pump(drain, channel, answered.body);
        }
        if (!cancelled(channel)) {
            say(drain, { op: "end", id });
        }
    } catch (error) {
        if (!cancelled(channel)) {
            say(drain, { op: "end", id, error: errorMessage(error) });
        }
    }
};

// A call answered here, never dispatched: the reader sends it over HTTP.
const refuse = (drain: Drain, id: number, why: string): void => {
    say(drain, { op: "head", id, status: 421, headers: [["content-type", "application/json"], [MUX_REFUSED_HEADER, "refused"]] });
    drain.send(muxDataFrame(id, utf8.encode(JSON.stringify({ error: why }))));
    say(drain, { op: "end", id });
};

const cancel = (channel: Channel): void => {
    channel.cancel.abort();
    // allow(silent-catch): a body cancelled because its reader left ends however it ends.
    void channel.reader?.cancel().catch(() => undefined);
};

// A message off the socket, or undefined for one that is no message of this protocol (not JSON, an op from a newer
// editor): the socket reads on.
const messageOf = (text: string): MuxClientMessage | undefined => {
    try {
        const parsed = MuxClientMessageSchema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : undefined;
    } catch {
        // allow(silent-catch): a frame that is not JSON says nothing; see above.
        return undefined;
    }
};

export interface MuxSession {
    // One text message off the socket. The editor sends no binary ones.
    readonly receive: (text: string) => void;
    // The socket closed: every call still open is cancelled.
    readonly closed: () => void;
}

export const createMuxSession = (
    // Answers one call; `signal` ends with its reader.
    call: (open: MuxOpen, signal: AbortSignal) => Promise<Response>,
    wire: MuxWire,
    limits: MuxLimits = MUX_LIMITS,
    // Asked at each call refused for want of a sign-in: whether the socket may bring about another.
    mayBeRefused: () => boolean = () => true,
): MuxSession => {
    const channels = new Map<number, Channel>();
    let open = true;
    const shut = (): void => {
        if (!open) {
            return;
        }
        open = false;
        ticks.dispose();
        drain.shut();
        for (const channel of channels.values()) {
            cancel(channel);
        }
        channels.clear();
    };
    const drain = drainOf(wire, limits, () => {
        wire.close(TRY_AGAIN_LATER, "the reader stopped reading");
        shut();
    });
    // allow(product-polling): a liveness tick on an open socket, so a reader tells a quiet daemon from a dead connection.
    const ticks = startPeriodic({ everyMs: limits.tickMs, run: () => say(drain, { op: "tick" }) });

    const opened = (message: MuxOpen): void => {
        if (channels.has(message.id)) {
            wire.close(PROTOCOL_ERROR, `channel ${String(message.id)} is already open`);
            shut();
            return;
        }
        const why = channels.size >= MUX_MAX_CHANNELS ? "too many channels open" : muxRefusal(message.method, message.path);
        if (why !== undefined) {
            refuse(drain, message.id, why);
            return;
        }
        const channel: Channel = { id: message.id, cancel: new AbortController(), reader: undefined };
        channels.set(message.id, channel);
        const dispatched = async (): Promise<Response> => {
            const response = await call(message, channel.cancel.signal);
            if (response.status === 401 && !mayBeRefused()) {
                wire.close(TRY_AGAIN_LATER, "too many calls without a sign-in");
                shut();
            }
            return response;
        };
        void answer(drain, channel, dispatched).finally(() => {
            if (channels.get(message.id) === channel) {
                channels.delete(message.id);
            }
        });
    };

    return {
        receive: (text) => {
            const message = open ? messageOf(text) : undefined;
            if (message?.op === "open") {
                opened(message);
                return;
            }
            const channel = message === undefined ? undefined : channels.get(message.id);
            if (channel !== undefined) {
                channels.delete(channel.id);
                cancel(channel);
            }
        },
        closed: shut,
    };
};
