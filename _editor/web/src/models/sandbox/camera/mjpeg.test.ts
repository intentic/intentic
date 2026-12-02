// The live preview's frames out of the daemon's MJPEG body: whole frames however the network cut the chunks, the frame
// count and capture time each part carries, a part with no length read to the next boundary, and a body that is not
// one refused rather than drawn as noise.
import { boundaryOf, mjpegFrames, mjpegReader } from "./mjpeg";

const encoder = new TextEncoder();
const BOUNDARY = `intentic-frame`;

// One part as hosts/camera/camera.routes.ts `mjpegPart` writes it.
const part = (jpeg: readonly number[], seq: number, captured: number, withLength = true): Uint8Array => {
    const head = [`--${BOUNDARY}`, `Content-Type: image/jpeg`, ...(withLength ? [`Content-Length: ${String(jpeg.length)}`] : []), `X-Intentic-Seq: ${String(seq)}`, `X-Intentic-Captured: ${String(captured)}`];
    return new Uint8Array([...encoder.encode(`${head.join(`\r\n`)}\r\n\r\n`), ...jpeg, 13, 10]);
};

const joined = (...parts: Uint8Array[]): Uint8Array => new Uint8Array(parts.flatMap((bytes) => [...bytes]));

it("reads the boundary a multipart content type names", () => {
    expect(boundaryOf(`multipart/x-mixed-replace; boundary=intentic-frame`)).toBe(BOUNDARY);
    expect(boundaryOf(`multipart/x-mixed-replace; boundary="quoted"`)).toBe(`quoted`);
    expect(boundaryOf(`application/json`)).toBeUndefined();
    expect(boundaryOf(null)).toBeUndefined();
});

it("hands over whole frames however the bytes were cut", () => {
    const bytes = joined(part([0xff, 0xd8, 1, 2, 0xff, 0xd9], 3, 1_000), part([0xff, 0xd8, 0x0d, 0x0a, 0xff, 0xd9], 5, 2_000));
    const read = mjpegReader(BOUNDARY);
    const frames = [...bytes].flatMap((byte) => read(new Uint8Array([byte])));
    expect(frames.map((frame) => [...frame.jpeg])).toEqual([
        [0xff, 0xd8, 1, 2, 0xff, 0xd9],
        [0xff, 0xd8, 0x0d, 0x0a, 0xff, 0xd9],
    ]);
    expect(frames.map((frame) => [frame.seq, frame.capturedMs])).toEqual([
        [3, 1_000],
        [5, 2_000],
    ]);
});

it("reads a part that names no length up to the next boundary", () => {
    const read = mjpegReader(BOUNDARY);
    expect(read(part([0xff, 0xd8, 7, 0xff, 0xd9], 1, 10, false))).toEqual([]);
    const frames = read(part([0xff, 0xd8, 0xff, 0xd9], 2, 20));
    expect(frames.map((frame) => [...frame.jpeg])).toEqual([
        [0xff, 0xd8, 7, 0xff, 0xd9],
        [0xff, 0xd8, 0xff, 0xd9],
    ]);
});

it("refuses a body that is not a stream of frames", () => {
    const read = mjpegReader(BOUNDARY);
    expect(() => read(encoder.encode(`{"error":"no"}\r\n\r\n`))).toThrow(/not a stream of frames/u);
});

it("reads frames off a body as it streams, and lets the body go when the reader stops", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
            controller.enqueue(part([0xff, 0xd8, 1, 0xff, 0xd9], 1, 100));
            controller.enqueue(part([0xff, 0xd8, 2, 0xff, 0xd9], 2, 200));
        },
        cancel: () => {
            cancelled = true;
        },
    });
    const seen: number[] = [];
    for await (const frame of mjpegFrames(body, BOUNDARY)) {
        seen.push(frame.seq ?? 0);
        if (seen.length === 2) {
            break;
        }
    }
    expect(seen).toEqual([1, 2]);
    expect(cancelled).toBe(true);
});
