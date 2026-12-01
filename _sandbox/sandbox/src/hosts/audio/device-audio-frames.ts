import {
    DEVICE_AUDIO_FRAME,
    DEVICE_AUDIO_FRAME_HEADER_BYTES,
    DEVICE_AUDIO_FRAME_MAX,
    DEVICE_AUDIO_PACKET_HEADER_BYTES,
    type DeviceAudioEndReason,
    type DeviceAudioEvent,
    DeviceAudioEndSchema,
    DeviceAudioEventSchema,
    type DeviceAudioHello,
    DeviceAudioHelloSchema,
} from "@intentic/sandbox-contract/schemas/device-audio";
import { parseJsonWith } from "@intentic/base/json";
import { opt } from "../../opt.js";

/* A DEVICE AUDIO STREAM'S FRAMES, READ (schemas/device-audio.ts): `u32 LE length | u8 type | payload`, split wherever the
   socket split them. A frame of a type this daemon does not know, or an event of a kind it does not, is skipped, so a
   newer remoted saying more is still heard; a frame that cannot be a frame (a length past the bound, a hello that is not
   one, audio before the hello) ends the stream as an `error`, since nothing after it can be trusted to line up. */

export type DeviceAudioFrame =
    | { readonly type: "hello"; readonly hello: DeviceAudioHello }
    // `seq` as a number: it counts 20 ms packets, which a u53 holds for 5.7 million years. monoNs stays a bigint.
    | { readonly type: "audio"; readonly seq: number; readonly monoNs: bigint; readonly packet: Uint8Array }
    | { readonly type: "tick"; readonly monoNs: bigint }
    | { readonly type: "event"; readonly event: DeviceAudioEvent }
    // `cut`: the body ended (or broke, or went quiet) without remoted's own end, read as `lost`.
    | { readonly type: "end"; readonly reason: DeviceAudioEndReason; readonly message?: string; readonly cut?: true };

export type DeviceAudioEndFrame = Extract<DeviceAudioFrame, { type: "end" }>;

export const CUT: DeviceAudioEndFrame = { type: "end", reason: "lost", cut: true };

const broken = (message: string): DeviceAudioEndFrame => ({ type: "end", reason: "error", message: `the device's audio stream is malformed: ${message}` });

// One frame's payload, decoded: undefined for one to skip, an `error` end for one that breaks the stream.
const decodeFrame = (type: number, payload: Buffer, helloSeen: boolean): DeviceAudioFrame | undefined => {
    if (type === DEVICE_AUDIO_FRAME.hello) {
        const hello = parseJsonWith(payload.toString("utf8"), DeviceAudioHelloSchema);
        return hello === undefined ? broken("its hello is not one this sandbox reads") : helloSeen ? broken("a second hello") : { type: "hello", hello };
    }
    if (!helloSeen) {
        return broken("a frame before the hello");
    }
    if (type === DEVICE_AUDIO_FRAME.audio) {
        if (payload.length <= DEVICE_AUDIO_PACKET_HEADER_BYTES) {
            return broken("an audio frame with no packet");
        }
        return {
            type: "audio",
            seq: Number(payload.readBigUInt64LE(0)),
            monoNs: payload.readBigUInt64LE(8),
            packet: payload.subarray(DEVICE_AUDIO_PACKET_HEADER_BYTES),
        };
    }
    if (type === DEVICE_AUDIO_FRAME.tick) {
        return payload.length < 8 ? broken("a short tick") : { type: "tick", monoNs: payload.readBigUInt64LE(0) };
    }
    if (type === DEVICE_AUDIO_FRAME.event) {
        const event = parseJsonWith(payload.toString("utf8"), DeviceAudioEventSchema);
        return event === undefined ? undefined : { type: "event", event };
    }
    if (type === DEVICE_AUDIO_FRAME.end) {
        const end = parseJsonWith(payload.toString("utf8"), DeviceAudioEndSchema.strip());
        return end === undefined ? { type: "end", reason: "error", message: "the device ended the stream without saying why" } : { type: "end", reason: end.reason, ...opt("message", end.message) };
    }
    return undefined;
};

/** A parser fed the body's chunks as they come: each call answers the frames the chunk completed. Stops at an end. */
export const deviceAudioFrameParser = (): ((chunk: Uint8Array) => DeviceAudioFrame[]) => {
    let pending: Buffer = Buffer.alloc(0);
    let helloSeen = false;
    let ended = false;
    return (chunk) => {
        if (ended) {
            return [];
        }
        pending = pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([pending, chunk]);
        const frames: DeviceAudioFrame[] = [];
        let at = 0;
        while (!ended && pending.length - at >= DEVICE_AUDIO_FRAME_HEADER_BYTES) {
            const length = pending.readUInt32LE(at);
            if (length < 1 || length > DEVICE_AUDIO_FRAME_MAX) {
                frames.push(broken(`a frame of ${length} bytes`));
                ended = true;
                break;
            }
            if (pending.length - at < 4 + length) {
                break;
            }
            const frame = decodeFrame(pending[at + 4] ?? 0, pending.subarray(at + DEVICE_AUDIO_FRAME_HEADER_BYTES, at + 4 + length), helloSeen);
            at += 4 + length;
            if (frame === undefined) {
                continue;
            }
            helloSeen ||= frame.type === "hello";
            ended = frame.type === "end";
            frames.push(frame);
        }
        // A copy of the tail: a packet handed out keeps only its own chunk alive, never the bytes still to come.
        pending = Buffer.from(pending.subarray(at));
        return frames;
    };
};

/**
 * A body read as frames, ending with its end: remoted's own, an `error` for one that broke, or `{reason: "lost", cut}`
 * for a body that ended or failed without one. Stopping early (a `return` from the consumer) stops the body's iterator,
 * which for a socket's response ends the request.
 */
export async function* deviceAudioFrames(body: AsyncIterable<Uint8Array>): AsyncGenerator<DeviceAudioFrame, void, undefined> {
    const parse = deviceAudioFrameParser();
    try {
        for await (const chunk of body) {
            for (const frame of parse(chunk)) {
                yield frame;
                if (frame.type === "end") {
                    return;
                }
            }
        }
    } catch {
        // allow(silent-catch): a socket that broke mid-body is a cut stream, which the end below says.
    }
    yield CUT;
}
