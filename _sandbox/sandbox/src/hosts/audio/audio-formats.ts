import { randomInt } from "node:crypto";
import { DEVICE_AUDIO_SAMPLE_RATE } from "@intentic/sandbox-contract/schemas/device-audio";
import type { AudioItem } from "./audio-reader.js";
import { opusSilence } from "./opus-packet.js";

/* A READER'S ITEMS AS BYTES, for `GET /audio/stream` (audio.routes.ts): raw PCM (`s16le`), a WAV of it, or Ogg Opus that
   carries the device's own packets re-muxed, never re-encoded. A hole (the stream reconnecting, sound dropped to keep
   up) is written as silence up to HOLE_FILL_MAX_MS, so a recording keeps the computer's time; a pause is left out. In
   Ogg, time the computer sent nothing is a 20 ms silence packet per frame, since an Ogg Opus stream's position is the
   sum of its packets. */

export type AudioFormat = "s16le" | "wav" | "ogg";

// The most of one hole written as silence; longer holes are shortened to this.
const HOLE_FILL_MAX_MS = 60_000;
// A page every 100 ms of sound: a recording cut off (a hang-up, `--seconds`) loses at most that much of its end, for 28
// bytes of page header per five packets.
const PAGE_PACKETS = 5;
// libopus's lookahead at 48 kHz, what its encoder asks a decoder to skip.
const PRE_SKIP = 312;
const FRAME_SAMPLES = 960;

/** A WAV header for 16-bit PCM; `dataBytes` unknown (a stream) writes the largest sizes, which a writer to a file mends. */
export const wavHeader = (rate: number, channels: 1 | 2, dataBytes = 0xff_ff_ff_ff - 36): Buffer => {
    const header = Buffer.alloc(44);
    header.write("RIFF", 0, "ascii");
    header.writeUInt32LE(Math.min(0xff_ff_ff_ff, dataBytes + 36), 4);
    header.write("WAVEfmt ", 8, "ascii");
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(rate, 24);
    header.writeUInt32LE(rate * channels * 2, 28);
    header.writeUInt16LE(channels * 2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36, "ascii");
    header.writeUInt32LE(dataBytes, 40);
    return header;
};

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_unused, index) => {
    let crc = index << 24;
    for (let bit = 0; bit < 8; bit += 1) {
        crc = crc & 0x80_00_00_00 ? (crc << 1) ^ 0x04_c1_1d_b7 : crc << 1;
    }
    return crc >>> 0;
});

/** Ogg's page checksum: CRC-32, polynomial 0x04C11DB7, unreflected, starting at zero. Pure. */
export const oggCrc = (bytes: Uint8Array): number => {
    let crc = 0;
    for (let index = 0; index < bytes.length; index += 1) {
        crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ bytes[index]!) & 0xff]!) >>> 0;
    }
    return crc;
};

interface Page {
    readonly packets: readonly Uint8Array[];
    readonly granule: bigint;
    readonly flags: number;
}

const pageBytes = (serial: number, sequence: number, page: Page): Buffer => {
    let lacingLength = 0;
    let bodyLength = 0;
    for (let index = 0; index < page.packets.length; index += 1) {
        const len = page.packets[index]!.length;
        lacingLength += Math.floor(len / 255) + 1;
        bodyLength += len;
    }
    const bytes = Buffer.allocUnsafe(27 + lacingLength + bodyLength);
    bytes.write("OggS", 0, "ascii");
    bytes[4] = 0;
    bytes[5] = page.flags;
    bytes.writeBigInt64LE(page.granule, 6);
    bytes.writeUInt32LE(serial, 14);
    bytes.writeUInt32LE(sequence, 18);
    bytes.writeUInt32LE(0, 22);
    bytes[26] = lacingLength;
    let laceAt = 27;
    let bodyAt = 27 + lacingLength;
    for (let index = 0; index < page.packets.length; index += 1) {
        const packet = page.packets[index]!;
        let remaining = packet.length;
        while (remaining >= 255) {
            bytes[laceAt++] = 255;
            remaining -= 255;
        }
        bytes[laceAt++] = remaining;
        bytes.set(packet, bodyAt);
        bodyAt += packet.length;
    }
    bytes.writeUInt32LE(oggCrc(bytes), 22);
    return bytes;
};

export interface OggOpusMuxer {
    // The two header pages: OpusHead (beginning of stream) and OpusTags.
    readonly head: () => Buffer;
    // A packet whose first sample is at wallMs; a page when one filled.
    readonly packet: (packet: Uint8Array, wallMs: number, samples: number) => Buffer | undefined;
    // Silence up to wallMs (a tick, or a hole); a page when one filled.
    readonly fillTo: (wallMs: number, capMs?: number) => Buffer | undefined;
    // Time from here on is counted afresh: a pause is not filled.
    readonly rebase: () => void;
    // The last page, ending the stream.
    readonly end: () => Buffer;
}

/** An Ogg Opus stream of the device's packets, its position in 48 kHz samples kept in step with the computer's clock. */
export const oggOpusMuxer = (channels: 1 | 2, comment: string, serial: number = randomInt(1, 0x7f_ff_ff_ff)): OggOpusMuxer => {
    let sequence = 0;
    let granule = 0n;
    let pending: Uint8Array[] = [];
    // The wall time and position a stretch of time is counted from: set by the first packet after a start or a rebase.
    let base: { readonly ms: number; readonly granule: bigint } | undefined;
    const silence = opusSilence(channels);
    const page = (flags: number): Buffer => {
        const bytes = pageBytes(serial, sequence, { packets: pending, granule, flags });
        sequence += 1;
        pending = [];
        return bytes;
    };
    const add = (packet: Uint8Array, samples: number): Buffer | undefined => {
        pending.push(packet);
        granule += BigInt(samples);
        return pending.length >= PAGE_PACKETS ? page(0) : undefined;
    };
    const fillTo = (wallMs: number, capMs = HOLE_FILL_MAX_MS): Buffer | undefined => {
        if (base === undefined) {
            return undefined;
        }
        const target = base.granule + BigInt(Math.round((wallMs - base.ms) * (DEVICE_AUDIO_SAMPLE_RATE / 1000)));
        const frames = Math.min(Number((target - granule) / BigInt(FRAME_SAMPLES)), Math.floor((capMs * DEVICE_AUDIO_SAMPLE_RATE) / 1000 / FRAME_SAMPLES));
        const pages: Buffer[] = [];
        for (let frame = 0; frame < frames; frame += 1) {
            const filled = add(silence, FRAME_SAMPLES);
            if (filled !== undefined) {
                pages.push(filled);
            }
        }
        if (frames < Number((target - granule) / BigInt(FRAME_SAMPLES))) {
            // A hole longer than the cap: what is left of it is not written, and time is counted from here.
            base = { ms: wallMs, granule };
        }
        return pages.length === 0 ? undefined : Buffer.concat(pages);
    };
    return {
        head: () => {
            const opusHead = Buffer.alloc(19);
            opusHead.write("OpusHead", 0, "ascii");
            opusHead[8] = 1;
            opusHead[9] = channels;
            opusHead.writeUInt16LE(PRE_SKIP, 10);
            opusHead.writeUInt32LE(DEVICE_AUDIO_SAMPLE_RATE, 12);
            const vendor = Buffer.from("intentic");
            const note = Buffer.from(comment);
            const tags = Buffer.alloc(8 + 4 + vendor.length + 4 + 4 + note.length);
            tags.write("OpusTags", 0, "ascii");
            tags.writeUInt32LE(vendor.length, 8);
            vendor.copy(tags, 12);
            tags.writeUInt32LE(1, 12 + vendor.length);
            tags.writeUInt32LE(note.length, 16 + vendor.length);
            note.copy(tags, 20 + vendor.length);
            pending = [opusHead];
            const first = page(0x02);
            pending = [tags];
            return Buffer.concat([first, page(0)]);
        },
        packet: (packet, wallMs, samples) => {
            base ??= { ms: wallMs, granule };
            const filled = fillTo(wallMs);
            const added = add(packet, samples);
            return filled === undefined ? added : added === undefined ? filled : Buffer.concat([filled, added]);
        },
        fillTo,
        rebase: () => {
            base = undefined;
        },
        end: () => page(0x04),
    };
};

/** One reader's items as the bytes of a format; `head` first, `end` last. */
export interface FormatWriter {
    readonly head: () => Buffer | undefined;
    readonly item: (item: AudioItem) => Buffer | undefined;
    readonly end: () => Buffer | undefined;
}

const pcmBytes = (pcm: Int16Array): Buffer => Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);

// PCM: the samples as they come, and silence for a hole up to the cap.
const pcmWriter = (rate: number, channels: 1 | 2, header: Buffer | undefined): FormatWriter => ({
    head: () => header,
    item: (item) => {
        if (item.type === "pcm") {
            return pcmBytes(item.pcm);
        }
        if (item.type === "gap") {
            const frames = Math.round((Math.min(HOLE_FILL_MAX_MS, item.toMs - item.fromMs) * rate) / 1000);
            return frames > 0 ? Buffer.alloc(frames * channels * 2) : undefined;
        }
        return undefined;
    },
    end: () => undefined,
});

// Ogg: its header pages once the device stream said its channels, then its packets, silence for time with none.
const oggWriter = (comment: string): FormatWriter => {
    let muxer: OggOpusMuxer | undefined;
    return {
        head: () => undefined,
        item: (item) => {
            if (item.type === "start") {
                if (muxer !== undefined) {
                    return undefined;
                }
                muxer = oggOpusMuxer(item.channels, comment);
                return muxer.head();
            }
            if (item.type === "opus") {
                return muxer?.packet(item.packet, item.wallMs, item.samples);
            }
            if (item.type === "tick" || item.type === "gap") {
                return muxer?.fillTo(item.type === "tick" ? item.wallMs : item.toMs);
            }
            if (item.type === "paused") {
                muxer?.rebase();
            }
            return undefined;
        },
        end: () => muxer?.end(),
    };
};

/** The writer for a format; `rate` and `channels` are the reader's (an Ogg stream takes the device's own). */
export const formatWriter = (format: AudioFormat, rate: number, channels: 1 | 2, comment: string): FormatWriter =>
    format === "ogg" ? oggWriter(comment) : pcmWriter(rate, channels, format === "wav" ? wavHeader(rate, channels) : undefined);
