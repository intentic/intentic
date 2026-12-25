import { formatWriter, oggCrc, oggOpusMuxer, wavHeader } from "./audio-formats.js";
import { SILENCE_MONO } from "../remote/device-frames.testing.js";

// The bytes `GET /audio/stream` writes: a WAV header a file writer can mend, PCM with holes kept as silence, and Ogg
// Opus pages carrying the device's packets with their position kept in the computer's time.

interface ReadPage {
    readonly flags: number;
    readonly granule: bigint;
    readonly sequence: number;
    readonly packets: Buffer[];
    readonly crcHolds: boolean;
}

// Ogg pages read back, each packet whole (no packet here spans pages).
const pagesOf = (bytes: Buffer): ReadPage[] => {
    const pages: ReadPage[] = [];
    let at = 0;
    while (at < bytes.length) {
        expect(bytes.subarray(at, at + 4).toString("ascii")).toBe("OggS");
        const segments = bytes[at + 26] ?? 0;
        const lacing = [...bytes.subarray(at + 27, at + 27 + segments)];
        const size = 27 + segments + lacing.reduce((sum, value) => sum + value, 0);
        const page = Buffer.from(bytes.subarray(at, at + size));
        const crc = page.readUInt32LE(22);
        page.writeUInt32LE(0, 22);
        const packets: Buffer[] = [];
        let offset = 27 + segments;
        let length = 0;
        for (const value of lacing) {
            length += value;
            if (value < 255) {
                packets.push(page.subarray(offset, offset + length));
                offset += length;
                length = 0;
            }
        }
        pages.push({ flags: page[5] ?? 0, granule: page.readBigInt64LE(6), sequence: page.readUInt32LE(18), packets, crcHolds: oggCrc(page) === crc });
        at += size;
    }
    return pages;
};

test("a WAV header says 16-bit PCM at the rate and channels, with the largest sizes for a stream and the true ones for a file", () => {
    const streaming = wavHeader(16_000, 1);
    expect([streaming.toString("ascii", 0, 4), streaming.toString("ascii", 8, 16), streaming.toString("ascii", 36, 40)]).toEqual(["RIFF", "WAVEfmt ", "data"]);
    expect([streaming.readUInt16LE(22), streaming.readUInt32LE(24), streaming.readUInt32LE(28), streaming.readUInt16LE(34)]).toEqual([1, 16_000, 32_000, 16]);
    expect(streaming.readUInt32LE(4)).toBe(0xff_ff_ff_ff);
    const file = wavHeader(48_000, 2, 192_000);
    expect([file.readUInt32LE(4), file.readUInt32LE(40), file.readUInt16LE(32)]).toEqual([192_036, 192_000, 4]);
});

test("PCM is written as it comes, a hole as silence, and a pause as nothing", () => {
    const writer = formatWriter("s16le", 8_000, 1, "source=rog:mic");
    expect(writer.head()).toBeUndefined();
    expect(writer.item({ type: "pcm", pcm: Int16Array.from([1, -1]), wallMs: 0 })).toEqual(Buffer.from([1, 0, 0xff, 0xff]));
    expect(writer.item({ type: "gap", fromMs: 0, toMs: 10, reason: "reconnecting" })).toEqual(Buffer.alloc(160));
    expect(writer.item({ type: "paused", wallMs: 5 })).toBeUndefined();
    expect(formatWriter("wav", 8_000, 1, "").head()?.length).toBe(44);
});

test("Ogg carries the device's packets as they came, its header pages first, silence for time the computer sent none, and an end page", () => {
    const muxer = oggOpusMuxer(1, "source=rog:output", 77);
    const packet = Uint8Array.from([0xf8, 0x01, 0x02]);
    const bytes = Buffer.concat(
        [
            muxer.head(),
            muxer.packet(packet, 1_000, 960),
            // 80 ms later than the last packet ended: four silence packets come first.
            muxer.packet(packet, 1_100, 960),
            muxer.fillTo(1_160),
            muxer.end(),
        ].filter((part) => part !== undefined),
    );
    const pages = pagesOf(bytes);
    expect(pages.every((page) => page.crcHolds)).toBe(true);
    expect(pages.map((page) => page.sequence)).toEqual([0, 1, 2, 3]);
    const [head, tags, full, last] = pages;
    expect([head?.flags, tags?.flags, full?.flags, last?.flags]).toEqual([0x02, 0, 0, 0x04]);
    const opusHead = head?.packets[0] ?? Buffer.alloc(0);
    expect([opusHead.toString("ascii", 0, 8), opusHead[8], opusHead[9], opusHead.readUInt16LE(10), opusHead.readUInt32LE(12)]).toEqual(["OpusHead", 1, 1, 312, 48_000]);
    expect(tags?.packets[0]?.toString("latin1")).toContain("source=rog:output");
    // 1 packet, 4 silences (a page of five, 100 ms), then 1 packet and 2 silences to the tick at 160 ms: 8 frames of 960.
    expect(full?.packets.map((one) => [...one])).toEqual([[...packet], ...Array.from({ length: 4 }, () => [...SILENCE_MONO])]);
    expect(last?.packets.map((one) => [...one])).toEqual([[...packet], [...SILENCE_MONO], [...SILENCE_MONO]]);
    expect([full?.granule, last?.granule]).toEqual([5n * 960n, 8n * 960n]);
});

test("after a pause, Ogg counts time afresh instead of filling it", () => {
    const muxer = oggOpusMuxer(2, "", 1);
    muxer.head();
    muxer.packet(Uint8Array.from([0xfc, 1]), 0, 960);
    muxer.rebase();
    muxer.packet(Uint8Array.from([0xfc, 2]), 600_000, 960);
    expect(pagesOf(muxer.end())[0]?.granule).toBe(2n * 960n);
});
