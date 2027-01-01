/* What an Opus packet's TOC byte says of it (RFC 6716, section 3.1), for the broker's timing and the Ogg muxer: how
   much sound it holds, and whether it was coded in stereo. */

// The frame duration each configuration names, in 48 kHz samples: SILK 10/20/40/60 ms, hybrid 10/20, CELT 2.5/5/10/20.
const SILK_SAMPLES = [480, 960, 1920, 2880] as const;
const HYBRID_SAMPLES = [480, 960] as const;
const CELT_SAMPLES = [120, 240, 480, 960] as const;

const frameSamples = (config: number): number => {
    if (config < 12) {
        return SILK_SAMPLES[config & 3] ?? 960;
    }
    if (config < 16) {
        return HYBRID_SAMPLES[config & 1] ?? 960;
    }
    return CELT_SAMPLES[config & 3] ?? 960;
};

/** The samples per channel a packet holds at 48 kHz: its frame duration times the frames its code says it carries. */
export const opusPacketSamples = (packet: Uint8Array): number => {
    const toc = packet[0] ?? 0;
    const code = toc & 3;
    const frames = code === 0 ? 1 : code === 3 ? (packet[1] ?? 0) & 0x3f : 2;
    return frameSamples(toc >> 3) * frames;
};

/** A 20 ms CELT fullband silence packet, mono or stereo: what the Ogg muxer writes for time the computer sent nothing. */
export const opusSilence = (channels: 1 | 2): Uint8Array => Uint8Array.from([channels === 2 ? 0xfc : 0xf8, 0xff, 0xfe]);
