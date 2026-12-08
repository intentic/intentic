// ONE H.264 STREAM THROUGH WEBCODECS' `VideoDecoder`, for videoSink.ts: each message the daemon tagged keyframe or
// delta is handed to the decoder as AVCC, the decoder configured at the stream's first keyframe with the record of its
// parameter sets (avcc.ts). What comes out goes to the sink with whether the daemon marked it quiet; a decoder that
// fails asks for a fresh stream, unless this browser plainly cannot decode it, which is said once instead.

import { avcInput, type AvcInput } from "./avcc";
import { closeCodec } from "./media/worker/decodeSeams";

// Microseconds per frame at the daemon's fixed 30fps, since chunks require an increasing timestamp.
const FRAME_US = Math.round(1_000_000 / 30);

// Streams in a row whose decoder failed before decoding one frame, after which this browser is taken to be unable to
// decode them at all. Each failure asks for a keyframe, the daemon answers with a fresh stream, and its `ready` blanks
// the picture: in a browser that failed every keyframe (WebKitGTK with no H.264 decoder, 2026-12-08) the pane flashed
// between a black stage and the settled still forever.
export const FAILED_STREAMS_GIVE_UP = 3;

export interface VideoStreamEvents {
    // A decoded frame, and whether the daemon marked it quiet; the receiver closes it.
    readonly output: (frame: globalThis.VideoFrame, quiet: boolean) => void;
    // The decoder lost the stream (a decode error closes it): only a fresh stream, with its own `ready`, decodes again.
    readonly lost: () => void;
    // This browser cannot decode the stream, in its decoder's words: nothing more should be asked of the daemon.
    readonly refused: (reason: string) => void;
}

export interface VideoStream {
    // A fresh stream on this codec; a second call replaces the decoder rather than stacking one.
    readonly start: (codec: string) => void;
    readonly push: (bytes: Uint8Array, key: boolean, quiet: boolean) => void;
    readonly close: () => void;
}

export const videoStream = (events: VideoStreamEvents): VideoStream => {
    let decoder: VideoDecoder | undefined;
    let codec = ``;
    let input: AvcInput = avcInput();
    let stamp = 0;
    // Deltas are dropped until a keyframe arrives: feeding the decoder a delta first throws and closes it for good.
    let awaitingKey = true;
    // Which submitted frames were quiet, by the timestamp the decoder hands back; keyed rather than queued, so a
    // frame the decoder dropped cannot shift every answer after it.
    const quietAt = new Map<number, boolean>();
    // Whether this stream has decoded a frame, and how many streams before it failed without one.
    let decodedOne = false;
    let failedStreams = 0;

    const close = (): void => {
        closeCodec(decoder);
        decoder = undefined;
        quietAt.clear();
    };

    // NotSupportedError is a codec refused outright; the stream failing before any frame, stream after stream, is one
    // refused in practice.
    const lost = (error?: { readonly name: string; readonly message: string }): void => {
        awaitingKey = true;
        quietAt.clear();
        if (!decodedOne) {
            failedStreams += 1;
        }
        if (error?.name === `NotSupportedError` || failedStreams >= FAILED_STREAMS_GIVE_UP) {
            close();
            events.refused(error?.message || codec);
            return;
        }
        events.lost();
    };

    const output = (frame: globalThis.VideoFrame): void => {
        decodedOne = true;
        failedStreams = 0;
        const quiet = quietAt.get(frame.timestamp) ?? false;
        quietAt.delete(frame.timestamp);
        events.output(frame, quiet);
    };

    return {
        start: (next) => {
            close();
            stamp = 0;
            awaitingKey = true;
            decodedOne = false;
            codec = next;
            input = avcInput();
            // Configured at the stream's first keyframe (push), whose parameter sets its description is built from. A
            // decode error closes the decoder, so the daemon is asked for a fresh stream, whose `ready` builds a new one,
            // rather than the socket torn down or the picture frozen until the next resize.
            decoder = new VideoDecoder({ output, error: (error) => lost(error) });
        },
        push: (bytes, key, quiet) => {
            const active = decoder;
            if (active === undefined || active.state === `closed` || (awaitingKey && !key)) {
                return;
            }
            const unit = input.take(bytes, key, active.state !== `configured`);
            if (unit.configure !== undefined) {
                try {
                    active.configure({ codec, optimizeForLatency: true, ...unit.configure });
                } catch (error) {
                    // A configuration this browser rejects outright (a codec string it cannot read).
                    lost({ name: `NotSupportedError`, message: error instanceof Error ? error.message : codec });
                    return;
                }
            }
            if (active.state !== `configured`) {
                return;
            }
            awaitingKey = false;
            stamp += FRAME_US;
            quietAt.set(stamp, quiet);
            try {
                active.decode(new EncodedVideoChunk({ type: key ? `key` : `delta`, timestamp: stamp, data: unit.data }));
            } catch {
                // A frame the decoder refused; recovery is a fresh keyframe, asked for since the periodic one is far.
                quietAt.delete(stamp);
                lost();
            }
        },
        close,
    };
};
