import {
    DEVICE_CAMERA_FRAME,
    DEVICE_CAMERA_TEST_VECTOR,
    type DeviceCameraEnd,
    type DeviceCameraEvent,
    type DeviceCameraHello,
} from "@intentic/sandbox-contract/schemas/device-camera";

// remoted's side of the frames (schemas/device-camera.ts), written as its codec writes them: for the parser's suite and
// the fake remoted the broker's suites read. Not part of the build.

const frame = (type: number, payload: Buffer): Buffer => {
    const head = Buffer.alloc(5);
    head.writeUInt32LE(payload.length + 1, 0);
    head[4] = type;
    return Buffer.concat([head, payload]);
};

export const helloFrame = (hello: DeviceCameraHello): Buffer => frame(DEVICE_CAMERA_FRAME.hello, Buffer.from(JSON.stringify(hello)));

export const pictureFrame = (seq: number, monoNs: bigint, jpeg: Uint8Array): Buffer => {
    const head = Buffer.alloc(16);
    head.writeBigUInt64LE(BigInt(seq), 0);
    head.writeBigUInt64LE(monoNs, 8);
    return frame(DEVICE_CAMERA_FRAME.frame, Buffer.concat([head, jpeg]));
};

export const tickFrame = (monoNs: bigint): Buffer => {
    const payload = Buffer.alloc(8);
    payload.writeBigUInt64LE(monoNs, 0);
    return frame(DEVICE_CAMERA_FRAME.tick, payload);
};

export const eventFrame = (event: DeviceCameraEvent): Buffer => frame(DEVICE_CAMERA_FRAME.event, Buffer.from(JSON.stringify(event)));

export const endFrame = (end: DeviceCameraEnd): Buffer => frame(DEVICE_CAMERA_FRAME.end, Buffer.from(JSON.stringify(end)));

// The contract's vector, byte for byte: hello, frame, tick, end.
export const testVectorBytes = (): Buffer =>
    Buffer.concat([
        helloFrame(DEVICE_CAMERA_TEST_VECTOR.hello),
        Buffer.from(DEVICE_CAMERA_TEST_VECTOR.frameHex, "hex"),
        Buffer.from(DEVICE_CAMERA_TEST_VECTOR.tickHex, "hex"),
        endFrame(DEVICE_CAMERA_TEST_VECTOR.end),
    ]);

// The vector's picture: a JPEG's start and end markers, which no decoder needs to accept.
export const MARKERS = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);

// The vector's clock: monoNs 1e9 at wallMs 1_764_590_400_000.
export const VECTOR_WALL_MS = DEVICE_CAMERA_TEST_VECTOR.hello.clock.wallMs;
const VECTOR_MONO_NS = BigInt(DEVICE_CAMERA_TEST_VECTOR.hello.clock.monoNs);

// `ms` after the hello's reading, in the computer's clock.
export const monoAt = (ms: number): bigint => VECTOR_MONO_NS + BigInt(Math.round(ms * 1_000_000));
