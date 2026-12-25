import { MuxServerMessageSchema, readMuxDataFrame } from "@intentic/sandbox-contract/protocol/stream-mux";
import { MUX_LIMITS, type MuxLimits, type MuxSession, type MuxWire } from "@intentic/sandbox-contract/protocol/stream-mux-session";
import { createDaemonMuxSession } from "./stream-mux.js";

// The editor's half of a socket of channels, written as plainly as a test can read it: each `fetch` opens a channel on
// an in-memory session and answers the Response its head, frames and end make, so a suite can hand it to an oRPC client
// in place of HTTP and compare the two.

interface Pending {
    readonly answered: (response: Response) => void;
    readonly failed: (error: Error) => void;
    body: ReadableStreamDefaultController<Uint8Array> | undefined;
}

export interface MuxHarness {
    readonly session: MuxSession;
    readonly fetch: (request: Request) => Promise<Response>;
    // Every frame the session sent, in order, and how it closed the socket, if it did.
    readonly sent: (string | Uint8Array)[];
    readonly closedWith: { code: number; reason: string } | undefined;
    // Bytes the fake socket says are waiting to leave; a frame's `sent` is called only once the test drains it.
    buffered: number;
    readonly drain: () => void;
}

// What the fake socket holds: bytes it says wait to leave, and how the session closed it, if it did.
interface WireState {
    buffered: number;
    closedWith: { readonly code: number; readonly reason: string } | undefined;
}

const isText = (frame: string | Uint8Array): frame is string => typeof frame === "string";

export const muxHarness = (
    dispatch: (request: Request) => Promise<Response>,
    options: {
        readonly upgradeHeaders?: Record<string, string>;
        readonly limits?: Partial<MuxLimits>;
        readonly held?: boolean;
        readonly mayBeRefused?: () => boolean;
    } = {},
): MuxHarness => {
    const channels = new Map<number, Pending>();
    const waiting: (() => void)[] = [];
    const deliver = (frame: string | Uint8Array): void => {
        if (!isText(frame)) {
            const data = readMuxDataFrame(frame);
            channels.get(data?.id ?? 0)?.body?.enqueue(data?.payload ?? new Uint8Array());
            return;
        }
        const message = MuxServerMessageSchema.parse(JSON.parse(frame));
        if (message.op === `tick`) {
            return;
        }
        const pending = channels.get(message.id);
        if (pending === undefined) {
            return;
        }
        if (message.op === `head`) {
            const body = new ReadableStream<Uint8Array>({ start: (controller) => void (pending.body = controller) });
            const nullBody = message.status === 204 || message.status === 304;
            pending.answered(new Response(nullBody ? null : body, { status: message.status, headers: message.headers }));
            return;
        }
        channels.delete(message.id);
        if (message.error === undefined) {
            pending.body?.close();
        } else {
            pending.body?.error(new TypeError(message.error));
            pending.failed(new TypeError(message.error));
        }
    };
    const sent: (string | Uint8Array)[] = [];
    const state: WireState = { buffered: 0, closedWith: undefined };
    const wire: MuxWire = {
        send: (frame, left) => {
            sent.push(frame);
            deliver(frame);
            if (options.held === true) {
                waiting.push(left);
            } else {
                queueMicrotask(left);
            }
        },
        buffered: () => state.buffered,
        close: (code, reason) => {
            state.closedWith = { code, reason };
        },
    };
    const session = createDaemonMuxSession(
        dispatch,
        wire,
        { url: `http://sandbox-test.local/system/mux`, headers: new Headers(options.upgradeHeaders ?? {}) },
        { ...MUX_LIMITS, ...options.limits },
        options.mayBeRefused,
    );
    let id = 0;
    const harness: MuxHarness = {
        session,
        sent,
        get closedWith() {
            return state.closedWith;
        },
        get buffered() {
            return state.buffered;
        },
        set buffered(bytes: number) {
            state.buffered = bytes;
        },
        drain: () => {
            state.buffered = 0;
            for (const left of waiting.splice(0)) {
                left();
            }
        },
        fetch: async (request) => {
            id += 1;
            const channel = id;
            const url = new URL(request.url);
            const body = request.method === `GET` ? undefined : await request.text();
            const answer = new Promise<Response>((answered, failed) => channels.set(channel, { answered, failed, body: undefined }));
            request.signal.addEventListener(`abort`, () => session.receive(JSON.stringify({ op: `cancel`, id: channel })), { once: true });
            session.receive(
                JSON.stringify({ op: `open`, id: channel, method: request.method, path: `${url.pathname}${url.search}`, headers: [...request.headers], body }),
            );
            return answer;
        },
    };
    return harness;
};
