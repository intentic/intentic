// One H.264 stream through WebCodecs, as the window's own socket sends it: the decoder is configured at the first
// keyframe with that keyframe's parameter sets and fed AVCC, a failure asks for a fresh stream, and a browser that
// cannot decode the stream is said once instead of asking the daemon for keyframe after keyframe, which restarted the
// stream and flashed the pane between black and the still forever (WebKitGTK with no H.264 decoder, 2026-12-08).
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { FAILED_STREAMS_GIVE_UP, videoStream } from "./videoStream";

class FakeDecoder {
    static made: FakeDecoder[] = [];
    state: CodecState = `unconfigured`;
    readonly configs: VideoDecoderConfig[] = [];
    readonly chunks: { readonly type: string; readonly timestamp: number; readonly data: Uint8Array }[] = [];
    constructor(readonly init: VideoDecoderInit) {
        FakeDecoder.made.push(this);
    }
    configure(config: VideoDecoderConfig): void {
        this.configs.push(config);
        this.state = `configured`;
    }
    decode(chunk: { readonly init: { readonly type: string; readonly timestamp: number; readonly data: Uint8Array } }): void {
        this.chunks.push(chunk.init);
    }
    close(): void {
        this.state = `closed`;
    }
    // The decoder hands back a frame of the last chunk.
    emit(): void {
        const frame = { timestamp: Math.round(1_000_000 / 30) * this.chunks.length, close: (): void => undefined };
        // SAFETY: the stream reads a frame's timestamp and hands it on, and the receiver here only closes it.
        this.init.output(frame as VideoFrame);
    }
    fail(name: string, message = `Decode error`): void {
        this.state = `closed`;
        this.init.error(new DOMException(message, name));
    }
}

const sps = [0x67, 0x42, 0xc0, 0x28, 0xda];
const pps = [0x68, 0xce, 0x0f, 0xc8];
const idr = [0x65, 0x88, 0x84];
const keyframe = new Uint8Array([0, 0, 0, 1, 0x09, 0xf0, 0, 0, 0, 1, ...sps, 0, 0, 0, 1, ...pps, 0, 0, 1, ...idr]);
const delta = new Uint8Array([0, 0, 0, 1, 0x41, 0x9a]);

const stream = () => {
    const refused: string[] = [];
    const said = { lost: 0, refused, frames: 0 };
    const video = videoStream({
        output: (frame) => {
            said.frames += 1;
            frame.close();
        },
        lost: () => (said.lost += 1),
        refused: (reason) => said.refused.push(reason),
    });
    return { video, said, decoder: (): FakeDecoder => FakeDecoder.made.at(-1)! };
};

beforeEach(() => {
    FakeDecoder.made = [];
    stubGlobal(`VideoDecoder`, FakeDecoder);
    stubGlobal(
        `EncodedVideoChunk`,
        class {
            constructor(readonly init: object) {}
        },
    );
});
afterEach(() => unstubAllGlobals());

it("configures the decoder at the first keyframe with that keyframe's parameter sets, and feeds it AVCC", () => {
    const { video, decoder } = stream();
    video.start(`avc1.42c028`);
    video.push(delta, false, false);
    expect(decoder().configs).toEqual([]);
    video.push(keyframe, true, false);
    expect(decoder().configs).toEqual([
        { codec: `avc1.42c028`, optimizeForLatency: true, description: new Uint8Array([1, 0x42, 0xc0, 0x28, 0xff, 0xe1, 0, 5, ...sps, 1, 0, 4, ...pps]) },
    ]);
    expect(decoder().chunks).toEqual([{ type: `key`, timestamp: expect.any(Number), data: new Uint8Array([0, 0, 0, 5, ...sps, 0, 0, 0, 4, ...pps, 0, 0, 0, 3, ...idr]) }]);
});

it("asks for a fresh stream when its decoder fails", () => {
    const { video, said, decoder } = stream();
    video.start(`avc1.42c028`);
    video.push(keyframe, true, false);
    decoder().fail(`EncodingError`);
    expect(said).toMatchObject({ lost: 1, refused: [] });
});

it("says a codec this browser refuses once, and asks the daemon for nothing more", () => {
    const { video, said, decoder } = stream();
    video.start(`avc1.42c028`);
    video.push(keyframe, true, false);
    decoder().fail(`NotSupportedError`, `No decoder found for codec avc1.42c028`);
    expect(said).toMatchObject({ lost: 0, refused: [`No decoder found for codec avc1.42c028`] });
    // Nothing more reaches a decoder that is gone.
    video.push(keyframe, true, false);
    expect(decoder().chunks).toHaveLength(1);
});

it("takes a stream that fails before any frame, stream after stream, as one this browser cannot decode", () => {
    const { video, said, decoder } = stream();
    for (let streams = 1; streams <= FAILED_STREAMS_GIVE_UP; streams += 1) {
        // Each failure's keyframe ask brings a fresh stream and its `ready`.
        video.start(`avc1.42c028`);
        video.push(keyframe, true, false);
        decoder().fail(`EncodingError`);
    }
    expect(said).toMatchObject({ lost: FAILED_STREAMS_GIVE_UP - 1, refused: [`Decode error`] });
});

it("starts the count over once a stream decodes a frame", () => {
    const { video, said, decoder } = stream();
    for (let streams = 1; streams < FAILED_STREAMS_GIVE_UP; streams += 1) {
        video.start(`avc1.42c028`);
        video.push(keyframe, true, false);
        decoder().fail(`EncodingError`);
    }
    video.start(`avc1.42c028`);
    video.push(keyframe, true, false);
    decoder().emit();
    decoder().fail(`EncodingError`);
    expect(said).toMatchObject({ lost: FAILED_STREAMS_GIVE_UP, refused: [], frames: 1 });
});
