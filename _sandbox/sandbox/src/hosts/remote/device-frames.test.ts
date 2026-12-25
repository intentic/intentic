import { DEVICE_AUDIO_FRAME_MAX, DEVICE_AUDIO_TEST_VECTOR } from "@intentic/sandbox-contract/schemas/device-audio";
import { DEVICE_CAMERA_TEST_VECTOR } from "@intentic/sandbox-contract/schemas/device-camera";
import { deviceAudioFrames } from "../audio/device-audio-frames.js";
import { deviceCameraFrames } from "../camera/device-camera-frames.js";
import { AUDIO_VECTOR, CAMERA_VECTOR, endFrame, eventFrame, frame, helloFrame, MARKERS, mediaFrame, SILENCE_MONO, tickFrame } from "./device-frames.testing.js";

// The streams' codec held to the contract's own bytes, as remoted's wire tests hold its writer, and to what a socket
// does to them: split anywhere, cut anywhere.

const HELLO = helloFrame(DEVICE_AUDIO_TEST_VECTOR.hello);

async function* chunksOf(bytes: Buffer, size: number): AsyncGenerator<Uint8Array> {
    for (let at = 0; at < bytes.length; at += size) {
        yield bytes.subarray(at, at + size);
    }
}

// Media compared as plain bytes: a frame's is a view into a Buffer.
const read = async (frames: AsyncIterable<object>): Promise<object[]> => {
    const all: object[] = [];
    for await (const one of frames) {
        all.push(Object.fromEntries(Object.entries(one).map(([key, value]) => [key, value instanceof Uint8Array ? [...value] : value])));
    }
    return all;
};
const heard = (...frames: Buffer[]): Promise<object[]> => read(deviceAudioFrames(chunksOf(Buffer.concat(frames), 1 << 20)));
const malformed = (why: string): object => ({ type: "end", reason: "error", message: `the device's audio stream is malformed: ${why}` });

test("the contract's vectors read as their four frames, however the socket splits them", async () => {
    for (const size of [1, 2, 5, 7, 64, 1 << 20]) {
        expect(await read(deviceAudioFrames(chunksOf(AUDIO_VECTOR, size)))).toEqual([
            { type: "hello", hello: DEVICE_AUDIO_TEST_VECTOR.hello },
            { type: "audio", seq: 7, monoNs: 1_000_000_000n, packet: [...SILENCE_MONO] },
            { type: "tick", monoNs: 2_000_000_000n },
            { type: "end", reason: "revoked" },
        ]);
        expect(await read(deviceCameraFrames(chunksOf(CAMERA_VECTOR, size)))).toEqual([
            { type: "hello", hello: DEVICE_CAMERA_TEST_VECTOR.hello },
            { type: "frame", seq: 3, monoNs: 1_000_000_000n, jpeg: [...MARKERS] },
            { type: "tick", monoNs: 2_000_000_000n },
            { type: "end", reason: "revoked" },
        ]);
    }
});

test("a frame type or an event this daemon does not know is skipped, and what follows is read", async () => {
    expect(await heard(HELLO, frame(9, Buffer.from([0])), eventFrame({ kind: "dancer" }), eventFrame({ kind: "overrun", droppedMs: 40 }), endFrame({ reason: "lost", message: "unplugged" }))).toEqual([
        expect.objectContaining({ type: "hello" }),
        { type: "event", event: { kind: "overrun", droppedMs: 40 } },
        { type: "end", reason: "lost", message: "unplugged" },
    ]);
});

test("a frame that cannot be one ends the stream as an error, and nothing after it is read", async () => {
    const oversized = Buffer.alloc(5);
    oversized.writeUInt32LE(DEVICE_AUDIO_FRAME_MAX + 1, 0);
    expect(await heard(oversized, HELLO)).toEqual([malformed(`a frame of ${DEVICE_AUDIO_FRAME_MAX + 1} bytes`)]);
    expect(await heard(mediaFrame(1, 1n, SILENCE_MONO), HELLO)).toEqual([malformed("a frame before the hello")]);
    expect((await heard(HELLO, HELLO, tickFrame(1n))).slice(1)).toEqual([malformed("a second hello")]);
    expect((await heard(HELLO, mediaFrame(1, 1n, new Uint8Array()), tickFrame(1n))).slice(1)).toEqual([malformed("a frame with nothing in it")]);
});

test("a body cut mid-frame, or that breaks, reads as lost after the whole frames it carried", async () => {
    const cut = { type: "end", reason: "lost", cut: true };
    expect((await heard(HELLO, mediaFrame(1, 5n, SILENCE_MONO).subarray(0, -2))).slice(1)).toEqual([cut]);
    async function* breaking(): AsyncGenerator<Uint8Array> {
        yield HELLO;
        throw new Error("ECONNRESET");
    }
    expect((await read(deviceAudioFrames(breaking()))).slice(1)).toEqual([cut]);
});
