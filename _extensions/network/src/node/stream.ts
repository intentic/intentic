import { type KeyStatement, type ServedEnvelope, STREAM_EVENTS } from "@intentic/network-protocol";

/* GET v4/stream: server-sent events as this node takes them, `event: envelope` with the envelope (or a husk) as its data
   and `event: keys` with `{ author, statement }` for a statement of a key set, for the authors asked (`authors=a,b`) or
   every author it holds. Nothing is replayed on open: a reader compares heads first, then listens. The sandbox's public
   door hands the backend's answer on as it is written (the daemon's proxy forwards the response body as a stream), so
   the events reach the reader as they happen. Bounded: a stream lasts ten minutes, then the reader reconnects
   (EventSource does by itself); a comment line every 25 seconds keeps idle proxies from cutting it; at most 32 at once,
   the next answered 503. */

export interface StreamDeps {
    readonly onEnvelope: (listener: (served: ServedEnvelope) => void) => () => void;
    readonly onStatement: (listener: (author: string, statement: KeyStatement) => void) => () => void;
    readonly lifetimeMs?: number;
    readonly keepaliveMs?: number;
    readonly maxOpen?: number;
}

const HEADERS = { "content-type": `text/event-stream; charset=utf-8`, "cache-control": `no-store`, "access-control-allow-origin": `*`, "x-accel-buffering": `no` };


export const streamDoor = ({ onEnvelope, onStatement, lifetimeMs = 10 * 60_000, keepaliveMs = 25_000, maxOpen = 32 }: StreamDeps) => {
    let open = 0;
    const encoder = new TextEncoder();
    // `authors` undefined streams every author.
    return (authors: ReadonlySet<string> | undefined): Response => {
        if (open >= maxOpen) {
            return Response.json({ error: `too many readers are streaming this node; try again shortly` }, { status: 503, headers: { "retry-after": `30` } });
        }
        open += 1;
        let closed = false;
        let stop = (): void => undefined;
        const wanted = (author: string): boolean => authors === undefined || authors.has(author);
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
                const disposeEnvelopes = onEnvelope((served) => {
                    if (wanted(served.head.author)) {
                        write(`event: ${STREAM_EVENTS.envelope}\ndata: ${JSON.stringify(served)}\n\n`);
                    }
                });
                const disposeStatements = onStatement((author, statement) => {
                    if (wanted(author)) {
                        write(`event: ${STREAM_EVENTS.keys}\ndata: ${JSON.stringify({ author, statement })}\n\n`);
                    }
                });
                // allow(product-polling): an SSE comment line keeps an idle stream through proxies that close a silent
                // connection; it lives only as long as this one reader's stream.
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
                    disposeEnvelopes();
                    disposeStatements();
                    clearInterval(keepalive);
                    clearTimeout(lifetime);
                };
            },
            cancel: () => stop(),
        });
        return new Response(body, { status: 200, headers: HEADERS });
    };
};
