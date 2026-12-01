import { DEVICE_AUDIO_TEST_VECTOR } from "@intentic/sandbox-contract/schemas/device-audio";
import { type DeviceAudioFrame, deviceAudioFrameParser, deviceAudioFrames } from "./device-audio-frames.js";
import { audioFrame, endFrame, eventFrame, helloFrame, testVectorBytes, tickFrame } from "./device-audio-frames.testing.js";

// The stream's frames as remoted writes them (schemas/device-audio.ts), read however the socket splits them.

const VECTOR_FRAMES: DeviceAudioFrame[] = [
    { type: "hello", hello: { ...DEVICE_AUDIO_TEST_VECTOR.hello, clock: { ...DEVICE_AUDIO_TEST_VECTOR.hello.clock } } },
    { type: "audio", seq: 7, monoNs: 1_000_000_000n, packet: Uint8Array.from([0xf8, 0xff, 0xfe]) },
    { type: "tick", monoNs: 2_000_000_000n },
    { type: "end", reason: "revoked" },
];

// Packets compared as plain bytes: a parser's packet is a view into a Buffer.
const plain = (frames: readonly DeviceAudioFrame[]): unknown[] =>
    frames.map((frame) => (frame.type === "audio" ? { ...frame, packet: [...frame.packet] } : frame));

async function* chunked(bytes: Buffer, cuts: readonly number[]): AsyncGenerator<Uint8Array> {
    let at = 0;
    for (const cut of [...cuts, bytes.length]) {
        yield bytes.subarray(at, cut);
        at = cut;
    }
}

const collect = async (body: AsyncIterable<Uint8Array>): Promise<DeviceAudioFrame[]> => {
    const frames: DeviceAudioFrame[] = [];
    for await (const frame of deviceAudioFrames(body)) {
        frames.push(frame);
    }
    return frames;
};

test("the contract's test vector reads as its four frames, byte for byte", async () => {
    const bytes = testVectorBytes();
    // The hello's JSON is exactly what JSON.stringify writes, so its frame's length is fixed by the vector.
    expect(bytes.readUInt32LE(0)).toBe(Buffer.byteLength(JSON.stringify(DEVICE_AUDIO_TEST_VECTOR.hello)) + 1);
    expect(plain(await collect(chunked(bytes, [])))).toEqual(plain(VECTOR_FRAMES));
});

test("frames split at every byte boundary, and at random ones, read the same", async () => {
    const bytes = testVectorBytes();
    const everyByte = Array.from({ length: bytes.length - 1 }, (_unused, index) => index + 1);
    expect(plain(await collect(chunked(bytes, everyByte)))).toEqual(plain(VECTOR_FRAMES));
    let seed = 7;
    const random = (): number => {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        return seed / 2_147_483_648;
    };
    for (let round = 0; round < 50; round += 1) {
        const cuts = [...new Set(Array.from({ length: 1 + Math.floor(random() * 8) }, () => 1 + Math.floor(random() * (bytes.length - 1))))].toSorted((a, b) => a - b);
        expect(plain(await collect(chunked(bytes, cuts)))).toEqual(plain(VECTOR_FRAMES));
    }
});

test("a body that ends without an end frame is a cut stream, read as lost", async () => {
    const bytes = Buffer.concat([helloFrame(DEVICE_AUDIO_TEST_VECTOR.hello), audioFrame(1, 5n, Uint8Array.from([1, 2, 3]))]);
    // Cut mid-frame too: the half frame is dropped, never read as audio.
    const frames = await collect(chunked(bytes.subarray(0, bytes.length - 2), []));
    expect(frames.map((frame) => frame.type)).toEqual(["hello", "end"]);
    expect(frames.at(-1)).toEqual({ type: "end", reason: "lost", cut: true });
});

test("a body that breaks mid-read is a cut stream too", async () => {
    async function* breaking(): AsyncGenerator<Uint8Array> {
        yield helloFrame(DEVICE_AUDIO_TEST_VECTOR.hello);
        throw new Error("ECONNRESET");
    }
    expect((await collect(breaking())).map((frame) => frame.type)).toEqual(["hello", "end"]);
});

test("events are read, and an event or a frame type this daemon does not know is skipped", async () => {
    const unknownType = Buffer.from("02000000" + "09" + "00", "hex");
    const unknownEvent = eventFrame({ kind: "paused" }).toString("hex").replace(Buffer.from('"paused"').toString("hex"), Buffer.from('"dancer"').toString("hex"));
    const bytes = Buffer.concat([
        helloFrame(DEVICE_AUDIO_TEST_VECTOR.hello),
        unknownType,
        Buffer.from(unknownEvent, "hex"),
        eventFrame({ kind: "overrun", droppedMs: 40 }),
        tickFrame(3n),
        endFrame({ reason: "shutdown" }),
    ]);
    expect(await collect(chunked(bytes, [3, 40]))).toEqual([
        expect.objectContaining({ type: "hello" }),
        { type: "event", event: { kind: "overrun", droppedMs: 40 } },
        { type: "tick", monoNs: 3n },
        { type: "end", reason: "shutdown" },
    ]);
});

test("a frame that cannot be one ends the stream as an error, and nothing after it is read", () => {
    const parse = deviceAudioFrameParser();
    const oversized = Buffer.alloc(5);
    oversized.writeUInt32LE(70_000, 0);
    expect(parse(oversized)).toEqual([{ type: "end", reason: "error", message: "the device's audio stream is malformed: a frame of 70000 bytes" }]);
    expect(parse(helloFrame(DEVICE_AUDIO_TEST_VECTOR.hello))).toEqual([]);
    expect(deviceAudioFrameParser()(audioFrame(1, 1n, Uint8Array.from([1])))).toEqual([
        { type: "end", reason: "error", message: "the device's audio stream is malformed: a frame before the hello" },
    ]);
});
