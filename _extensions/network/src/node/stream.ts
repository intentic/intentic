import { type Checkpoint, STREAM_EVENT } from "@intentic/network-protocol";

/* GET v2/log/stream: server-sent events, one `event: checkpoint` with the checkpoint as its data when the stream opens
   (when the log has one) and again each time the log grows. The sandbox's public door hands the backend's answer on as
   it is written (the daemon's proxy forwards the response body as a stream), so the events reach the reader as they
   happen. Bounded: a stream lasts ten minutes, then the reader reconnects (EventSource does by itself); a comment line
   every 25 seconds keeps idle proxies from cutting it; at most 32 at once, the next answered 503. */

export interface StreamDeps {
    readonly latest: () => Checkpoint | undefined;
    readonly onCheckpoint: (listener: (checkpoint: Checkpoint) => void) => () => void;
    readonly lifetimeMs?: number;
    readonly keepaliveMs?: number;
    readonly maxOpen?: number;
}

const HEADERS = { "content-type": `text/event-stream; charset=utf-8`, "cache-control": `no-store`, "access-control-allow-origin": `*`, "x-accel-buffering": `no` };

export const streamDoor = ({ latest, onCheckpoint, lifetimeMs = 10 * 60_000, keepaliveMs = 25_000, maxOpen = 32 }: StreamDeps) => {
    let open = 0;
    const encoder = new TextEncoder();
    return (): Response => {
        if (open >= maxOpen) {
            return Response.json({ error: `too many readers are streaming this log; try again shortly` }, { status: 503, headers: { "retry-after": `30` } });
        }
        open += 1;
        let closed = false;
        let stop = (): void => undefined;
        const body = new ReadableStream<Uint8Array>({
            start: (controller) => {
                const write = (text: string): void => {
                    try {
                        controller.enqueue(encoder.encode(text));
                    } catch {
                        // allow(silent-catch): a stream the reader already left takes no more; stopping it is the answer
                        stop();
                    }
                };
                const send = (checkpoint: Checkpoint): void => write(`event: ${STREAM_EVENT}\ndata: ${JSON.stringify(checkpoint)}\n\n`);
                const current = latest();
                if (current !== undefined) {
                    send(current);
                }
                const dispose = onCheckpoint(send);
                const keepalive = setInterval(() => write(`: keepalive\n\n`), keepaliveMs);
                const lifetime = setTimeout(() => {
                    stop();
                    controller.close();
                }, lifetimeMs);
                keepalive.unref?.();
                lifetime.unref?.();
                stop = () => {
                    if (closed) {
                        return;
                    }
                    closed = true;
                    open -= 1;
                    dispose();
                    clearInterval(keepalive);
                    clearTimeout(lifetime);
                };
            },
            cancel: () => stop(),
        });
        return new Response(body, { status: 200, headers: HEADERS });
    };
};
