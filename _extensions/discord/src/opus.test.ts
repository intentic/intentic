import { Readable } from "node:stream";
import { createAudioResource, StreamType } from "@discordjs/voice";
import { OpusEncoder } from "mediaplex";
import { discordFramesOf } from "./audio.js";

// The native codec as voice.ts uses it, both ways: an assumption that breaks silently on an upgrade, not on an edit.
test("speech encodes to packets that decode back to 20 ms Buffers, and a corrupt packet throws and costs only itself", async () => {
    // Half a second of a 24 kHz voice, as the daemon streams it.
    async function* voice(): AsyncGenerator<Uint8Array> {
        yield new Uint8Array(Int16Array.from({ length: 12_000 }, (_, i) => Math.round(Math.sin((2 * Math.PI * 180 * i) / 24_000) * 8_000)).buffer);
    }
    const encoder = new OpusEncoder(48_000, 2);
    const decoder = new OpusEncoder(48_000, 2);
    const packets: Buffer[] = [];
    for await (const frame of discordFramesOf(voice(), 24_000)) {
        packets.push(encoder.encode(frame));
    }
    expect(packets).toHaveLength(25);
    expect(() => decoder.decode(Buffer.from([0xff, 0x00, 0x13]))).toThrow();
    const decoded = packets.map((packet) => decoder.decode(packet));
    // Buffers, not Uint8Arrays: voice.ts collects these with Buffer.concat. 960 stereo s16 samples each.
    expect(decoded.every((pcm) => Buffer.isBuffer(pcm) && pcm.length === 3_840)).toBe(true);
    // @discordjs/voice's raw-PCM path reaches for an Opus package this tree leaves out; ready packets need none.
    expect(createAudioResource(Readable.from(packets), { inputType: StreamType.Opus }).edges).toEqual([]);
});
