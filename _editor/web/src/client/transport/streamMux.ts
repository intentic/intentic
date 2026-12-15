import { MUX_REFUSED_HEADER, MUX_TICK_MS, type MuxClientMessage, MuxServerMessageSchema, readMuxDataFrame } from "@intentic/sandbox-contract/protocol/stream-mux";

// One window's socket of channels to its sandbox (the contract's protocol/stream-mux.ts), the editor's half: each call
// put on it answers a Response built from its channel's head, binary frames and end, so whoever reads it (the oRPC
// client, an SSE iterator, a blob reader) reads it as it reads fetch's. muxCarrier.ts decides what rides here.

/** What this needs of a socket, which a browser's `WebSocket` already is. */
export interface MuxSocket extends EventTarget {
    binaryType: BinaryType;
    readonly readyState: number;
    send(data: string): void;
    close(code?: number, reason?: string): void;
}

/** One call, as a channel opens it: what fetch would have sent. */
export interface MuxCall {
    readonly method: `GET` | `POST` | `PUT` | `DELETE`;
    // The path on the daemon, its query included.
    readonly path: string;
    readonly headers: readonly (readonly [string, string])[];
    readonly body?: string;
    readonly signal: AbortSignal;
}

export type MuxState = `opening` | `open` | `closed`;

// WebSocket.OPEN, as a readyState reads it.
const OPEN = 1;

// A socket that has not opened in this long never will soon enough: the window's calls go over HTTP meanwhile.
const MUX_OPEN_MS = 5_000;
// Three ticks missed is a dead connection the browser has not noticed (a laptop that slept, a network that moved).
const SILENT_MS = 3 * MUX_TICK_MS;

// What a call reads when its socket went away under it: a dropped connection, as fetch reports one.
const dropped = (): TypeError => new TypeError(`the sandbox's socket closed`);

// What a socket whose binaryType is `arraybuffer` delivers.
type SocketData = string | ArrayBuffer | Blob;

const isText = (data: SocketData): data is string => typeof data === `string`;

// Why a call stopped, as fetch rejects with it: the signal's own reason, or an AbortError when it gave none.
const reasonOf = (signal: AbortSignal): Error =>
    signal.reason instanceof Error ? signal.reason : new DOMException(`The call was cancelled.`, `AbortError`);

// An answer that carries no body by its status, which a Response refuses one for.
const NULL_BODY: ReadonlySet<number> = new Set([101, 204, 205, 304]);

interface Channel {
    readonly answered: (response: Response) => void;
    readonly failed: (error: Error) => void;
    readonly signal: AbortSignal;
    readonly stop: () => void;
    body: ReadableStreamDefaultController<Uint8Array> | undefined;
    headed: boolean;
}

export class StreamMux {
    state: MuxState = `opening`;
    // Settles true once the socket opens, false if it closes (or times out) first.
    readonly ready: Promise<boolean>;
    private readonly channels = new Map<number, Channel>();
    private next = 0;
    private opening: ReturnType<typeof setTimeout> | undefined;
    // A dead connection says nothing, and the daemon's tick (every MUX_TICK_MS) is the only word that it lives: each
    // message it sends puts this off again, and a socket silent past SILENT_MS is closed.
    private silence: ReturnType<typeof setTimeout> | undefined;
    private readonly closedListeners: (() => void)[] = [];
    private opened: (open: boolean) => void = () => undefined;

    constructor(private readonly socket: MuxSocket) {
        socket.binaryType = `arraybuffer`;
        this.ready = new Promise((resolve) => (this.opened = resolve));
        socket.addEventListener(`open`, () => {
            if (this.state !== `opening`) {
                return;
            }
            this.state = `open`;
            clearTimeout(this.opening);
            this.heard();
            this.opened(true);
        });
        // SAFETY: a socket's `message` events are MessageEvents, their data a string or, binaryType set above, an ArrayBuffer.
        socket.addEventListener(`message`, (event) => this.message((event as MessageEvent<SocketData>).data));
        socket.addEventListener(`close`, () => this.ended());
        this.opening = setTimeout(() => {
            if (this.state === `opening`) {
                this.close();
            }
        }, MUX_OPEN_MS);
    }

    private heard(): void {
        clearTimeout(this.silence);
        this.silence = setTimeout(() => this.close(), SILENT_MS);
    }

    /** Runs `listener` once, when the socket has closed and every call on it has been told. */
    onClosed(listener: () => void): void {
        this.closedListeners.push(listener);
    }

    /** Puts one call on the socket: its Response once the head arrives, rejected as fetch rejects (an abort, a drop). */
    carry(call: MuxCall): Promise<Response> {
        if (this.state !== `open` || this.socket.readyState !== OPEN) {
            return Promise.reject(dropped());
        }
        if (call.signal.aborted) {
            return Promise.reject(reasonOf(call.signal));
        }
        this.next += 1;
        const id = this.next;
        return new Promise<Response>((answered, failed) => {
            const abort = (): void => this.abort(id, reasonOf(call.signal));
            call.signal.addEventListener(`abort`, abort, { once: true });
            const stop = (): void => call.signal.removeEventListener(`abort`, abort);
            this.channels.set(id, { answered, failed, signal: call.signal, stop, body: undefined, headed: false });
            const open: MuxClientMessage = { op: `open`, id, method: call.method, path: call.path, headers: call.headers.map(([name, value]) => [name, value]) };
            if (call.body !== undefined) {
                open.body = call.body;
            }
            this.socket.send(JSON.stringify(open));
        });
    }

    close(): void {
        this.socket.close();
        // A socket closed before it opened, or one the browser has not let go of yet, ends its calls now.
        this.ended();
    }

    private message(data: SocketData): void {
        this.heard();
        if (data instanceof ArrayBuffer) {
            const frame = readMuxDataFrame(new Uint8Array(data));
            const channel = frame === undefined ? undefined : this.channels.get(frame.id);
            channel?.body?.enqueue(frame?.payload ?? new Uint8Array());
            return;
        }
        if (!isText(data)) {
            return;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(data);
        } catch {
            // allow(silent-catch): a frame that is not JSON is no message of this protocol; the socket reads on.
            return;
        }
        const message = MuxServerMessageSchema.safeParse(parsed);
        if (!message.success || message.data.op === `tick`) {
            return;
        }
        const channel = this.channels.get(message.data.id);
        if (channel === undefined) {
            return;
        }
        if (message.data.op === `head`) {
            this.head(message.data.id, channel, message.data.status, message.data.headers);
            return;
        }
        this.channels.delete(message.data.id);
        channel.stop();
        if (message.data.error === undefined) {
            channel.body?.close();
            return;
        }
        const broke = new TypeError(message.data.error);
        channel.body?.error(broke);
        channel.failed(broke);
    }

    private head(id: number, channel: Channel, status: number, headers: readonly (readonly [string, string])[]): void {
        channel.headed = true;
        const body = NULL_BODY.has(status)
            ? null
            : new ReadableStream<Uint8Array>({
                  start: (controller) => {
                      channel.body = controller;
                  },
                  // The reader let go of it (an iterator returned, a body cancelled): the daemon stops the call.
                  cancel: () => this.abort(id, new DOMException(`The reader let go of the answer.`, `AbortError`)),
              });
        channel.answered(new Response(body, { status, headers: headers.map(([name, value]): [string, string] => [name, value]) }));
    }

    // The caller stopped listening: the daemon is told, and whoever still reads hears why.
    private abort(id: number, why: Error): void {
        const channel = this.channels.get(id);
        if (channel === undefined) {
            return;
        }
        this.channels.delete(id);
        channel.stop();
        if (this.socket.readyState === OPEN) {
            this.socket.send(JSON.stringify({ op: `cancel`, id } satisfies MuxClientMessage));
        }
        if (channel.headed) {
            try {
                channel.body?.error(why);
            } catch {
                // allow(silent-catch): a body already closed or errored has nothing more to be told.
            }
        } else {
            channel.failed(why);
        }
    }

    private ended(): void {
        if (this.state === `closed`) {
            return;
        }
        this.state = `closed`;
        this.opened(false);
        clearTimeout(this.opening);
        clearTimeout(this.silence);
        for (const channel of this.channels.values()) {
            channel.stop();
            const broke = dropped();
            if (channel.headed) {
                channel.body?.error(broke);
            } else {
                channel.failed(broke);
            }
        }
        this.channels.clear();
        for (const listener of this.closedListeners.splice(0)) {
            listener();
        }
    }
}

/** Whether an answer is the daemon declining to carry the call, which then goes over HTTP. */
export const refusedByMux = (response: Response): boolean => response.status === 421 && response.headers.get(MUX_REFUSED_HEADER) === `refused`;
