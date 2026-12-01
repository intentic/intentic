import {
    DEVICE_AUDIO_FRAME,
    DEVICE_AUDIO_TEST_VECTOR,
    type DeviceAudioEnd,
    type DeviceAudioEvent,
    type DeviceAudioHello,
} from "@intentic/sandbox-contract/schemas/device-audio";

// remoted's side of the frames (schemas/device-audio.ts), written as its codec writes them: for the parser's suite and
// the fake remoted the broker's suites read. Not part of the build.

const frame = (type: number, payload: Buffer): Buffer => {
    const head = Buffer.alloc(5);
    head.writeUInt32LE(payload.length + 1, 0);
    head[4] = type;
    return Buffer.concat([head, payload]);
};

export const helloFrame = (hello: DeviceAudioHello): Buffer => frame(DEVICE_AUDIO_FRAME.hello, Buffer.from(JSON.stringify(hello)));

export const audioFrame = (seq: number, monoNs: bigint, packet: Uint8Array): Buffer => {
    const head = Buffer.alloc(16);
    head.writeBigUInt64LE(BigInt(seq), 0);
    head.writeBigUInt64LE(monoNs, 8);
    return frame(DEVICE_AUDIO_FRAME.audio, Buffer.concat([head, packet]));
};

export const tickFrame = (monoNs: bigint): Buffer => {
    const payload = Buffer.alloc(8);
    payload.writeBigUInt64LE(monoNs, 0);
    return frame(DEVICE_AUDIO_FRAME.tick, payload);
};

export const eventFrame = (event: DeviceAudioEvent): Buffer => frame(DEVICE_AUDIO_FRAME.event, Buffer.from(JSON.stringify(event)));

export const endFrame = (end: DeviceAudioEnd): Buffer => frame(DEVICE_AUDIO_FRAME.end, Buffer.from(JSON.stringify(end)));

// The contract's vector, byte for byte: hello, audio, tick, end.
export const testVectorBytes = (): Buffer =>
    Buffer.concat([
        helloFrame(DEVICE_AUDIO_TEST_VECTOR.hello),
        Buffer.from(DEVICE_AUDIO_TEST_VECTOR.audioHex, "hex"),
        Buffer.from(DEVICE_AUDIO_TEST_VECTOR.tickHex, "hex"),
        endFrame(DEVICE_AUDIO_TEST_VECTOR.end),
    ]);

// A 20 ms CELT silence packet, mono: the vector's.
export const SILENCE_MONO = Uint8Array.from([0xf8, 0xff, 0xfe]);

// The vector's clock: monoNs 1e9 at wallMs 1_764_590_400_000.
export const VECTOR_WALL_MS = DEVICE_AUDIO_TEST_VECTOR.hello.clock.wallMs;
const VECTOR_MONO_NS = BigInt(DEVICE_AUDIO_TEST_VECTOR.hello.clock.monoNs);

// One second after the hello's reading, in the computer's clock.
export const monoAt = (ms: number): bigint => VECTOR_MONO_NS + BigInt(Math.round(ms * 1_000_000));
