import { DEVICE_CAMERA_FRAME_MAX, DEVICE_CAMERA_TEST_VECTOR } from "@intentic/sandbox-contract/schemas/device-camera";
import { type DeviceCameraFrame, deviceCameraFrameParser, deviceCameraFrames } from "./device-camera-frames.js";
import { endFrame, eventFrame, helloFrame, MARKERS, pictureFrame, testVectorBytes, tickFrame } from "./device-camera-frames.testing.js";

// The camera stream's codec held to the contract's own bytes (schemas/device-camera.ts DEVICE_CAMERA_TEST_VECTOR), as
// remoted's camera wire tests hold its writer, and to what a socket does to them: split anywhere.

const VECTOR: DeviceCameraFrame[] = [
    { type: "hello", hello: DEVICE_CAMERA_TEST_VECTOR.hello },
    { type: "frame", seq: 3, monoNs: 1_000_000_000n, jpeg: MARKERS },
    { type: "tick", monoNs: 2_000_000_000n },
    { type: "end", reason: "revoked" },
];

async function* chunksOf(bytes: Buffer, size: number): AsyncGenerator<Uint8Array> {
    for (let at = 0; at < bytes.length; at += size) {
        yield bytes.subarray(at, at + size);
    }
}

const read = async (body: AsyncIterable<Uint8Array>): Promise<DeviceCameraFrame[]> => {
    const frames: DeviceCameraFrame[] = [];
    for await (const frame of deviceCameraFrames(body)) {
        frames.push(frame);
    }
    return frames;
};

test("the contract's vector reads as its hello, frame, tick and end, the writer here writing the same bytes", async () => {
    expect(pictureFrame(3, 1_000_000_000n, MARKERS).toString("hex")).toBe(DEVICE_CAMERA_TEST_VECTOR.frameHex);
    expect(tickFrame(2_000_000_000n).toString("hex")).toBe(DEVICE_CAMERA_TEST_VECTOR.tickHex);
    const frames = await read(chunksOf(testVectorBytes(), 1 << 20));
    expect(frames.map((frame) => (frame.type === "frame" ? { ...frame, jpeg: [...frame.jpeg] } : frame))).toEqual(
        VECTOR.map((frame) => (frame.type === "frame" ? { ...frame, jpeg: [...frame.jpeg] } : frame)),
    );
});

test("however the socket splits it, a byte at a time included, the same frames come out", async () => {
    for (const size of [1, 2, 5, 7, 64]) {
        const frames = await read(chunksOf(testVectorBytes(), size));
        expect(frames.map((frame) => frame.type)).toEqual(["hello", "frame", "tick", "end"]);
    }
});

test("an event of a kind this daemon does not know is skipped; one it knows is read", async () => {
    const said = Buffer.from(`{"kind":"hdr-on"}`);
    const unknown = Buffer.concat([Buffer.from([said.length + 1, 0, 0, 0, 4]), said]);
    const parse = deviceCameraFrameParser();
    const frames = parse(Buffer.concat([helloFrame(DEVICE_CAMERA_TEST_VECTOR.hello), unknown, eventFrame({ kind: "paused" }), Buffer.from([2, 0, 0, 0, 9, 0])]));
    expect(frames.map((frame) => (frame.type === "event" ? frame.event : frame.type))).toEqual(["hello", { kind: "paused" }]);
});

test("a frame before the hello, a length past the bound, and a body cut short each end the stream saying how", async () => {
    expect(deviceCameraFrameParser()(pictureFrame(1, 1n, MARKERS))).toEqual([{ type: "end", reason: "error", message: "the device's camera stream is malformed: a frame before the hello" }]);
    const huge = Buffer.alloc(5);
    huge.writeUInt32LE(DEVICE_CAMERA_FRAME_MAX + 1, 0);
    expect(deviceCameraFrameParser()(huge)[0]).toMatchObject({ type: "end", reason: "error" });
    const cut = await read(chunksOf(Buffer.concat([helloFrame(DEVICE_CAMERA_TEST_VECTOR.hello), pictureFrame(1, 1n, MARKERS)]), 3));
    expect(cut.map((frame) => frame.type)).toEqual(["hello", "frame", "end"]);
    expect(cut.at(-1)).toEqual({ type: "end", reason: "lost", cut: true });
    expect(deviceCameraFrameParser()(Buffer.concat([helloFrame(DEVICE_CAMERA_TEST_VECTOR.hello), endFrame({ reason: "lost", message: "unplugged" })]))[1]).toEqual({
        type: "end",
        reason: "lost",
        message: "unplugged",
    });
});
