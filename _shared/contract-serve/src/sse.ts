// Wire format of an oRPC event iterator (`/events`, `/agent/attach`): `event: message` carries one JSON value, `event:
// done` ends iteration, `event: error` throws into the consumer. Written by hand rather than importing
// `encodeEventMessage`, a dependency the client doesn't declare.

const frame = (event: `message` | `done` | `error`, data?: unknown): string =>
    `event: ${event}\n${data === undefined ? `` : `data: ${JSON.stringify(data)}\n`}\n`;

// A comment, which an event-stream reader passes over.
const COMMENT = `:\n\n`;
// WebKitGTK hands a page a chunk's first 128 or so bytes and the rest only once more of the body arrives, so the last
// message before a pause sat unread until the next: a card waiting for the reader's answer, for as long as the turn waited
// on it (measured 2026-12-22, over plain HTTP/1.1; a body that is not chunked arrives whole). A comment sent just after,
// as a chunk of its own, brings it out; one that arrives before a busy page has begun on the message does not, so more
// follow, each after a longer wait.
const TAIL_MS = 10;
const TAIL_GROWTH = 4;
// How long a stream says nothing before a comment says it is still there, as the sandbox daemon's own streams do: the
// editor takes one silent for 30 seconds for dead and asks again (turnStream.ts ATTACH_SILENCE_MS).
const KEEP_ALIVE_MS = 5_000;

/** One emitter's control over a live stream: emit values, or end it. */
export interface StreamSink<T> {
    emit: (value: T) => void;
    close: () => void;
    readonly closed: boolean;
}

// Event-iterator response that runs as long as the consumer holds the body open. Teardown runs once, on whichever comes
// first: producer close, consumer cancel, or request abort (how the app drops a stream).
export const eventStream = <T>(request: Request, start: (sink: StreamSink<T>) => () => void): Response => {
    let teardown: (() => void) | undefined;
    let closed = false;
    let comment: ReturnType<typeof setTimeout> | undefined;
    const encoder = new TextEncoder();
    const over = (): void => {
        closed = true;
        clearTimeout(comment);
    };

    const stream = new ReadableStream<Uint8Array>({
        start: (controller) => {
            const push = (text: string): void => {
                try {
                    controller.enqueue(encoder.encode(text));
                } catch {
                    // allow(silent-catch): the consumer went away between the check and the enqueue; the abort listener cleans up.
                }
            };
            const commentIn = (ms: number): void => {
                clearTimeout(comment);
                comment = setTimeout(() => {
                    push(COMMENT);
                    commentIn(Math.min(ms * TAIL_GROWTH, KEEP_ALIVE_MS));
                }, ms);
            };
            commentIn(KEEP_ALIVE_MS);
            const end = (): void => {
                if (closed) {
                    return;
                }
                over();
                controller.close();
                teardown?.();
            };
            const sink: StreamSink<T> = {
                emit: (value) => {
                    if (!closed) {
                        push(frame(`message`, value));
                        commentIn(TAIL_MS);
                    }
                },
                close: () => {
                    if (!closed) {
                        push(frame(`done`));
                        end();
                    }
                },
                get closed() {
                    return closed;
                },
            };
            teardown = start(sink);
            if (closed) {
                // The producer closed before it handed its teardown over, so `end` had none to run.
                teardown();
            } else if (request.signal.aborted) {
                // Gone before the stream began: no `abort` is coming.
                end();
            } else {
                request.signal.addEventListener(`abort`, end);
            }
        },
        cancel: () => {
            over();
            teardown?.();
        },
    });

    return new Response(stream, {
        status: 200,
        headers: { "content-type": `text/event-stream`, "cache-control": `no-cache`, connection: `keep-alive` },
    });
};
