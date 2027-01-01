import { parseJsonWith } from "@intentic/base/json";
import type { z } from "zod";
import { opt } from "../../opt.js";

/* A DEVICE'S SOUND OR CAMERA STREAM, READ AS FRAMES (schemas/device-audio.ts, schemas/device-camera.ts, whose framing is
   one): `u32 LE length | u8 type | payload`, split wherever the socket split them. A frame of a type this daemon does not
   know, or an event of a kind it does not, is skipped, so a newer remoted saying more is still read; a frame that cannot
   be a frame (a length past the bound, a hello that is not one, anything before the hello) ends the stream as an `error`,
   since nothing after it can be trusted to line up. */

// How a stream ends; `cut`: the body ended (or broke, or went quiet) without remoted's own end, read as `lost`.
export interface EndFrame {
    readonly type: "end";
    readonly reason: "revoked" | "lost" | "shutdown" | "error";
    readonly message?: string;
    readonly cut?: true;
}

// monoNs stays a bigint; a media frame's `seq` is a number, which a u53 holds for longer than any stream runs.
export type DeviceFrame<Hello, Event, Media> =
    | { readonly type: "hello"; readonly hello: Hello }
    | Media
    | { readonly type: "tick"; readonly monoNs: bigint }
    | { readonly type: "event"; readonly event: Event }
    | EndFrame;

export interface FrameFormat<Hello, Event, Media> {
    // What the stream carries, for the words of a malformed one.
    readonly what: "audio" | "camera";
    readonly types: { readonly hello: number; readonly tick: number; readonly event: number; readonly end: number };
    readonly mediaType: number;
    readonly maxBytes: number;
    readonly hello: z.ZodType<Hello>;
    readonly event: z.ZodType<Event>;
    readonly end: z.ZodType<{ readonly reason: EndFrame["reason"]; readonly message?: string | undefined }>;
    // A sound packet or a picture; `bytes` is a view of the chunk it came in.
    readonly media: (seq: number, monoNs: bigint, bytes: Uint8Array) => Media;
}

export const CUT: EndFrame = { type: "end", reason: "lost", cut: true };

// The length and the type byte; and, before a media frame's bytes, its seq and monoNs.
const HEADER_BYTES = 5;
const MEDIA_HEADER_BYTES = 16;

/**
 * A body read as frames, ending with its end: remoted's own, an `error` for one that broke, or `CUT` for a body that
 * ended or failed without one. Stopping early (a `return` from the consumer) stops the body's iterator, which for a
 * socket's response ends the request.
 */
export const frameReader = <Hello, Event, Media extends { readonly type: string }>(format: FrameFormat<Hello, Event, Media>) => {
    type Frame = DeviceFrame<Hello, Event, Media>;
    const broken = (message: string): EndFrame => ({ type: "end", reason: "error", message: `the device's ${format.what} stream is malformed: ${message}` });

    // One frame's payload, decoded: undefined for one to skip, an `error` end for one that breaks the stream.
    const decode = (type: number, payload: Buffer, helloSeen: boolean): Frame | undefined => {
        if (type === format.types.hello) {
            const hello = parseJsonWith(payload.toString("utf8"), format.hello);
            return hello === undefined ? broken("its hello is not one this sandbox reads") : helloSeen ? broken("a second hello") : { type: "hello", hello };
        }
        if (!helloSeen) {
            return broken("a frame before the hello");
        }
        if (type === format.mediaType) {
            return payload.length <= MEDIA_HEADER_BYTES
                ? broken("a frame with nothing in it")
                : format.media(Number(payload.readBigUInt64LE(0)), payload.readBigUInt64LE(8), payload.subarray(MEDIA_HEADER_BYTES));
        }
        if (type === format.types.tick) {
            return payload.length < 8 ? broken("a short tick") : { type: "tick", monoNs: payload.readBigUInt64LE(0) };
        }
        if (type === format.types.event) {
            const event = parseJsonWith(payload.toString("utf8"), format.event);
            return event === undefined ? undefined : { type: "event", event };
        }
        if (type === format.types.end) {
            const end = parseJsonWith(payload.toString("utf8"), format.end);
            return end === undefined
                ? { type: "end", reason: "error", message: "the device ended the stream without saying why" }
                : { type: "end", reason: end.reason, ...opt("message", end.message) };
        }
        return undefined;
    };

    return async function* frames(body: AsyncIterable<Uint8Array>): AsyncGenerator<Frame, void, undefined> {
        let held: Uint8Array[] = [];
        let size = 0;
        // Bytes the frame being read takes: the chunks are joined once they are all here, not on each one's arrival.
        let need = HEADER_BYTES;
        let helloSeen = false;
        try {
            for await (const chunk of body) {
                if (chunk.length === 0) {
                    continue;
                }
                held.push(chunk);
                size += chunk.length;
                if (size < need) {
                    continue;
                }
                const bytes =
                    held.length === 1
                        ? Buffer.isBuffer(held[0])
                            ? held[0]
                            : Buffer.from(held[0]!.buffer, held[0]!.byteOffset, held[0]!.byteLength)
                        : Buffer.concat(held, size);
                let at = 0;
                need = HEADER_BYTES;
                while (bytes.length - at >= need) {
                    const length = bytes.readUInt32LE(at);
                    if (length < 1 || length > format.maxBytes) {
                        yield broken(`a frame of ${length} bytes`);
                        return;
                    }
                    need = Math.max(HEADER_BYTES, 4 + length);
                    if (bytes.length - at < need) {
                        break;
                    }
                    const frame = decode(bytes[at + 4] ?? 0, bytes.subarray(at + HEADER_BYTES, at + 4 + length), helloSeen);
                    at += 4 + length;
                    need = HEADER_BYTES;
                    if (frame === undefined) {
                        continue;
                    }
                    helloSeen ||= frame.type === "hello";
                    yield frame;
                    if (frame.type === "end") {
                        return;
                    }
                }
                // Copy the tail only when a frame was yielded from `bytes` and bytes remain: a frame handed out keeps
                // only its own bytes alive, never the ones still to come.
                if (at === bytes.length) {
                    held = [];
                    size = 0;
                } else if (at === 0) {
                    held = [bytes];
                    size = bytes.length;
                } else {
                    held = [Buffer.from(bytes.subarray(at))];
                    size = bytes.length - at;
                }
            }
        } catch {
            // a socket that broke mid-body is a cut stream, which the end below says.
        }
        yield CUT;
    };
};
