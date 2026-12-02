// A CAMERA'S LIVE PREVIEW, READ AS IT ARRIVES (2026-12-02): the daemon's `GET /camera/stream` answers
// `multipart/x-mixed-replace` MJPEG, a part per frame (hosts/camera/camera.routes.ts `mjpegPart`): its boundary line,
// headers naming the JPEG's length, the computer's frame count and its capture time, the JPEG, and a line ending it. An
// `<img>` would draw that by itself, but it cannot carry the daemon's bearer, so the editor reads the body with fetch and
// takes the frames out here. Pure over the bytes: chunks go in however the network cut them, whole frames come out.

export interface MjpegFrame {
    readonly jpeg: Uint8Array<ArrayBuffer>;
    // The computer's frame count (a gap is frames it dropped for a slow reader), and when it was captured, in its wall
    // clock's ms; undefined where a part did not say.
    readonly seq: number | undefined;
    readonly capturedMs: number | undefined;
}

/** The boundary a `multipart/*` content type names, undefined for one that names none. */
export const boundaryOf = (contentType: string | null): string | undefined => {
    const match = /boundary="?([^";\s]+)"?/iu.exec(contentType ?? ``);
    return match?.[1];
};

const HEADERS_END = [13, 10, 13, 10] as const;
// A part's headers past this many bytes are not a part's headers: the stream is not what it claims.
const HEADERS_MAX = 4_096;

const indexOf = (haystack: Uint8Array, needle: readonly number[], from: number): number => {
    const last = haystack.length - needle.length;
    outer: for (let at = from; at <= last; at += 1) {
        for (let index = 0; index < needle.length; index += 1) {
            if (haystack[at + index] !== needle[index]) {
                continue outer;
            }
        }
        return at;
    }
    return -1;
};

const numberOf = (headers: ReadonlyMap<string, string>, name: string): number | undefined => {
    const said = headers.get(name);
    const value = said === undefined ? Number.NaN : Number(said);
    return Number.isFinite(value) ? value : undefined;
};

/** A part's header block as names (lower-cased) to values, and whether it opened with the boundary. */
const partHead = (text: string, boundary: string) => {
    const lines = text.split(`\r\n`).filter((line) => line !== ``);
    const opens = lines[0]?.trim() === `--${boundary}`;
    const headers = new Map<string, string>();
    for (const line of opens ? lines.slice(1) : lines) {
        const colon = line.indexOf(`:`);
        if (colon > 0) {
            headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
        }
    }
    return { opens, headers };
};

/**
 * Takes the frames out of an MJPEG body cut into chunks: feed each chunk in order, and every frame it completes comes
 * back. A part without a length is read up to the next boundary. Throws on a stream that is not one.
 */
export const mjpegReader = (boundary: string) => {
    const decoder = new TextDecoder(`latin1`);
    const next = [13, 10, ...new TextEncoder().encode(`--${boundary}`)];
    let held = new Uint8Array(0);
    const take = (count: number): Uint8Array<ArrayBuffer> => {
        const taken = held.slice(0, count);
        held = held.slice(count);
        return taken;
    };
    // A part that names no length runs to the next boundary line; undefined until that has arrived.
    const untilBoundary = (bodyStart: number): number | undefined => {
        const found = indexOf(held, next, bodyStart);
        return found < 0 ? undefined : found - bodyStart;
    };
    // One frame out of what is held, or undefined until more arrives.
    const frame = (): MjpegFrame | undefined => {
        // Line endings between parts (the one after a JPEG) are not part of the next part's head.
        let start = 0;
        while (held[start] === 13 || held[start] === 10) {
            start += 1;
        }
        const end = indexOf(held, HEADERS_END, start);
        if (end < 0) {
            if (held.length - start > HEADERS_MAX) {
                throw new Error(`the camera's stream sent no frame headers`);
            }
            return undefined;
        }
        const head = partHead(decoder.decode(held.subarray(start, end)), boundary);
        if (!head.opens) {
            throw new Error(`the camera's stream is not a stream of frames`);
        }
        const bodyStart = end + HEADERS_END.length;
        const length = numberOf(head.headers, `content-length`) ?? untilBoundary(bodyStart);
        if (length === undefined || held.length < bodyStart + length) {
            return undefined;
        }
        take(bodyStart);
        return { jpeg: take(length), seq: numberOf(head.headers, `x-intentic-seq`), capturedMs: numberOf(head.headers, `x-intentic-captured`) };
    };
    return (chunk: Uint8Array): MjpegFrame[] => {
        const grown = new Uint8Array(held.length + chunk.length);
        grown.set(held);
        grown.set(chunk, held.length);
        held = grown;
        const frames: MjpegFrame[] = [];
        for (let found = frame(); found !== undefined; found = frame()) {
            frames.push(found);
        }
        return frames;
    };
};

/** Every frame of an MJPEG body, as it arrives; the body is let go when the caller stops reading. */
export async function* mjpegFrames(body: ReadableStream<Uint8Array>, boundary: string): AsyncGenerator<MjpegFrame> {
    const read = mjpegReader(boundary);
    const reader = body.getReader();
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                return;
            }
            yield* read(value);
        }
    } finally {
        try {
            await reader.cancel();
        } catch {
            // allow(silent-catch): a body that already failed has nothing left to let go; the failure reached the reader.
        }
    }
}
