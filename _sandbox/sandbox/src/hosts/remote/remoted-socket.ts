import { request } from "node:http";
import { type DeviceFrame, CUT } from "./device-frames.js";

/* A device's remoted, asked on the socket netd serves for it: no token, since netd serves that socket to the daemon
   alone. netd splices each connection down the uplink byte for byte with no deadline of its own, so a stream lasts as
   long as both ends keep it; the only clock on it is here: a stream that says nothing for STALL_MS while not paused is
   dead (remoted sends a tick at least every second), and is cut. */

// How long remoted gets to open capture and send the stream's head.
const OPEN_MS = 10_000;
// Ticks come at most a second apart: five seconds of nothing, not paused, is a stream that went.
const STALL_MS = 5_000;
// The most of a refusal's body read.
export const REFUSAL_BYTES = 16 * 1024;
const JSON_BYTES = 1024 * 1024;

// No answer the computer gave: no uplink, or nothing in time.
interface Unanswered {
    readonly ok: false;
    readonly status: 0;
    readonly error: string;
}

export const noAnswer = (error: Error): Unanswered => ({ ok: false, status: 0, error: `the device's remoted did not answer: ${error.message}` });

const CLOSED_BEFORE_OPEN: Unanswered = { ok: false, status: 0, error: "the stream was closed before it opened" };

/** A refusal's words: remoted's own, else the body as it came, else the status. Pure. */
export const refusalWords = (status: number, body: string, said: string | undefined): string =>
    said ?? (body.trim() === "" ? `the device answered ${status}` : body.trim().slice(0, 300));

export interface SocketAnswer {
    readonly status: number;
    readonly body: Buffer;
    readonly header: (name: string) => string | undefined;
}

export interface SocketAsk {
    readonly method?: "GET" | "POST" | "DELETE";
    readonly path: string;
    readonly timeoutMs: number;
    readonly limit?: number;
    // Sent as JSON.
    readonly body?: unknown;
}

/** One whole request on the socket, its body read up to `limit` bytes (a longer one is a failure, not a truncation). */
export const askSocket = (socket: string, ask: SocketAsk): Promise<SocketAnswer | Error> =>
    new Promise((resolve) => {
        const { method = "GET", path, timeoutMs, limit = JSON_BYTES } = ask;
        const payload = ask.body === undefined ? undefined : JSON.stringify(ask.body);
        const headers = { host: "remoted", ...(payload === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) }) };
        const asked = request({ socketPath: socket, method, path, timeout: timeoutMs, headers }, (response) => {
            const chunks: Buffer[] = [];
            let size = 0;
            response.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > limit) {
                    asked.destroy(new Error(`the answer ran past ${String(limit)} bytes`));
                    return;
                }
                chunks.push(chunk);
            });
            response.on("end", () => {
                const header = (name: string): string | undefined => {
                    const value = response.headers[name];
                    return Array.isArray(value) ? value[0] : value;
                };
                const body = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, size);
                resolve({ status: response.statusCode ?? 0, body, header });
            });
            response.on("error", resolve);
        });
        asked.on("timeout", () => asked.destroy(new Error("it did not answer in time")));
        asked.on("error", resolve);
        asked.end(payload);
    });

type AnyFrame = DeviceFrame<unknown, { readonly kind: string }, { readonly type: "audio" | "frame" }>;

// The frames of a body that may go quiet: cut after `stallMs` of nothing while not paused (a `paused` event stops the
// clock, any frame after starts it again), and the request ended once the reader stops for any reason.
async function* watched<Frame extends AnyFrame>(frames: AsyncIterable<Frame>, destroy: () => void, stallMs: number) {
    let stalled = false;
    const onStall = (): void => {
        stalled = true;
        destroy();
    };
    const arm = (): ReturnType<typeof setTimeout> => {
        const handle = setTimeout(onStall, stallMs);
        handle.unref();
        return handle;
    };
    let timer: ReturnType<typeof setTimeout> | undefined = arm();
    const reset = (): void => {
        if (timer !== undefined) {
            timer.refresh();
            return;
        }
        timer = arm();
    };
    try {
        for await (const frame of frames) {
            if (frame.type === "event" && frame.event.kind === "paused") {
                clearTimeout(timer);
                timer = undefined;
            } else {
                reset();
            }
            yield stalled && frame.type === "end" ? CUT : frame;
            if (frame.type === "end") {
                return;
            }
        }
    } finally {
        clearTimeout(timer);
        destroy();
    }
}

export interface FrameStreamAsk<Frame, Refusal> {
    readonly path: string;
    readonly accept: string;
    // Aborting ends the request, which closes capture on the computer.
    readonly signal: AbortSignal;
    readonly stallMs?: number | undefined;
    readonly read: (body: AsyncIterable<Uint8Array>) => AsyncIterable<Frame>;
    readonly refusal: (status: number, body: string) => Refusal;
}

/** A capture stream opened on the socket: its frames, what the device refused it with, or no answer. */
export const openFrameStream = <Frame extends AnyFrame, Refusal>(
    socket: string,
    ask: FrameStreamAsk<Frame, Refusal>,
): Promise<{ readonly ok: true; readonly frames: AsyncGenerator<Frame | typeof CUT, void, undefined> } | Refusal | Unanswered> =>
    new Promise((resolve) => {
        const { signal } = ask;
        if (signal.aborted) {
            resolve(CLOSED_BEFORE_OPEN);
            return;
        }
        const asked = request({ socketPath: socket, method: "GET", path: ask.path, timeout: OPEN_MS, headers: { host: "remoted", accept: ask.accept } });
        const destroy = (): void => {
            signal.removeEventListener("abort", destroy);
            asked.destroy();
        };
        signal.addEventListener("abort", destroy, { once: true });
        asked.on("response", (response) => {
            // The head came: from here the stall clock is the only one.
            asked.setTimeout(0);
            if (response.statusCode === 200) {
                resolve({ ok: true, frames: watched(ask.read(response), destroy, ask.stallMs ?? STALL_MS) });
                return;
            }
            const chunks: Buffer[] = [];
            let size = 0;
            const refused = (): void => {
                signal.removeEventListener("abort", destroy);
                resolve(ask.refusal(response.statusCode ?? 0, Buffer.concat(chunks).toString("utf8")));
            };
            response.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size <= REFUSAL_BYTES) {
                    chunks.push(chunk);
                }
            });
            response.on("end", refused);
            response.on("error", refused);
        });
        asked.on("timeout", () => asked.destroy());
        asked.on("error", (error) => {
            signal.removeEventListener("abort", destroy);
            resolve(signal.aborted ? CLOSED_BEFORE_OPEN : noAnswer(error));
        });
        asked.end();
    });
