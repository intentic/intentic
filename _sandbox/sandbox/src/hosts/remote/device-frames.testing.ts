import { DEVICE_AUDIO_FRAME as TYPES, DEVICE_AUDIO_TEST_VECTOR } from "@intentic/sandbox-contract/schemas/device-audio";
import { DEVICE_CAMERA_TEST_VECTOR } from "@intentic/sandbox-contract/schemas/device-camera";

// remoted's side of the frames (schemas/device-audio.ts, schemas/device-camera.ts, one framing), written as its codec
// writes them: for the reader's suite and the fake remoted the brokers' suites read. Not part of the build.

export const frame = (type: number, payload: Uint8Array): Buffer => {
    const head = Buffer.alloc(5);
    head.writeUInt32LE(payload.length + 1, 0);
    head[4] = type;
    return Buffer.concat([head, payload]);
};

const json = (type: number, value: unknown): Buffer => frame(type, Buffer.from(JSON.stringify(value)));

export const helloFrame = (hello: unknown): Buffer => json(TYPES.hello, hello);
export const eventFrame = (event: unknown): Buffer => json(TYPES.event, event);
export const endFrame = (end: unknown): Buffer => json(TYPES.end, end);

// A sound's packet or a camera's picture.
export const mediaFrame = (seq: number, monoNs: bigint, bytes: Uint8Array): Buffer => {
    const head = Buffer.alloc(16);
    head.writeBigUInt64LE(BigInt(seq), 0);
    head.writeBigUInt64LE(monoNs, 8);
    return frame(TYPES.audio, Buffer.concat([head, bytes]));
};

export const tickFrame = (monoNs: bigint): Buffer => {
    const payload = Buffer.alloc(8);
    payload.writeBigUInt64LE(monoNs, 0);
    return frame(TYPES.tick, payload);
};

// The contract's vectors, byte for byte: hello, a packet or a picture, tick, end.
const vectorBytes = (vector: { readonly hello: unknown; readonly tickHex: string; readonly end: unknown }, mediaHex: string): Buffer =>
    Buffer.concat([helloFrame(vector.hello), Buffer.from(mediaHex, "hex"), Buffer.from(vector.tickHex, "hex"), endFrame(vector.end)]);
export const AUDIO_VECTOR = vectorBytes(DEVICE_AUDIO_TEST_VECTOR, DEVICE_AUDIO_TEST_VECTOR.audioHex);
export const CAMERA_VECTOR = vectorBytes(DEVICE_CAMERA_TEST_VECTOR, DEVICE_CAMERA_TEST_VECTOR.frameHex);

// The vectors' media: a 20 ms CELT silence packet, mono; and a JPEG's start and end markers, which no decoder accepts.
export const SILENCE_MONO = Uint8Array.from([0xf8, 0xff, 0xfe]);
export const MARKERS = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);

// The vectors' one clock: monoNs 1e9 at this wall time, and the reading `ms` after it.
export const VECTOR_WALL_MS = DEVICE_AUDIO_TEST_VECTOR.hello.clock.wallMs;
export const monoAt = (ms: number): bigint => BigInt(DEVICE_AUDIO_TEST_VECTOR.hello.clock.monoNs) + BigInt(Math.round(ms * 1_000_000));
