// H.264 AS EVERY BROWSER'S DECODER TAKES IT. castd, and an older daemon's own stream, send Annex B: start codes, with SPS
// and PPS in band before every IDR. Chromium decodes that as it is, but WebKitGTK (the desktop app on Linux, Intentic
// OS) decodes WebCodecs through GStreamer, which reads `avc1` without a `description` as AVC with no codec data,
// refuses it in h264parse, and fails every keyframe with "Decode error". AVCC (each NAL unit behind its four-byte
// length) configured with the avcC record of the stream's parameter sets is the form every implementation takes:
// measured 2026-12-08 on WebKitGTK 2.54.3 with openh264 (Annex B: no frame; AVCC: every frame, none held back) and on
// Chromium (both). So each access unit is rewritten here, and the decoder is configured with the record built from the
// parameter sets its own keyframe carries. Nothing here parses past a NAL unit's header.

const SPS = 7;
const PPS = 8;
const AUD = 9;

// The NAL units of an Annex B buffer, without their start codes or the zero bytes trailing them; none where it has no
// start code at all.
export const nalUnits = (bytes: Uint8Array): Uint8Array[] => {
    const units: Uint8Array[] = [];
    const unit = (start: number, end: number): void => {
        let last = end;
        while (last > start && bytes[last - 1] === 0) {
            last -= 1;
        }
        if (last > start) {
            units.push(bytes.subarray(start, last));
        }
    };
    let start = -1;
    let at = 0;
    while (at + 2 < bytes.length) {
        // A third byte above 1 rules out a start code at any of the three positions it could close.
        if ((bytes[at + 2] ?? 0) > 1) {
            at += 3;
        } else if (bytes[at] === 0 && bytes[at + 1] === 0 && bytes[at + 2] === 1) {
            if (start >= 0) {
                unit(start, at);
            }
            at += 3;
            start = at;
        } else {
            at += 1;
        }
    }
    if (start >= 0) {
        unit(start, bytes.length);
    }
    return units;
};

const typeOf = (unit: Uint8Array): number => (unit[0] ?? 0) & 0x1f;

// The AVCDecoderConfigurationRecord (ISO/IEC 14496-15) of these parameter sets, with four-byte lengths; undefined
// without an SPS long enough to name its profile, or without a PPS. The high profiles' optional trailer is left out,
// which every decoder reads as absent.
export const avcDescription = (sps: readonly Uint8Array[], pps: readonly Uint8Array[]): Uint8Array | undefined => {
    const first = sps[0];
    if (first === undefined || first.length < 4 || pps.length === 0) {
        return undefined;
    }
    const spsSets = sps.slice(0, 31);
    const ppsSets = pps.slice(0, 255);
    const sized = (sets: readonly Uint8Array[]): number => sets.reduce((total, set) => total + 2 + set.length, 0);
    const record = new Uint8Array(7 + sized(spsSets) + sized(ppsSets));
    record.set([1, first[1] ?? 0, first[2] ?? 0, first[3] ?? 0, 0xff, 0xe0 | spsSets.length]);
    let at = 6;
    const put = (set: Uint8Array): void => {
        record[at] = set.length >> 8;
        record[at + 1] = set.length & 0xff;
        record.set(set, at + 2);
        at += 2 + set.length;
    };
    spsSets.forEach(put);
    record[at] = ppsSets.length;
    at += 1;
    ppsSets.forEach(put);
    return record;
};

// These NAL units, each behind its length in four big-endian bytes. Access unit delimiters are left out: AVCC frames
// the unit itself, and a delimiter in it is a byte some decoders stumble on.
export const lengthPrefixed = (units: readonly Uint8Array[]): Uint8Array => {
    const kept = units.filter((unit) => typeOf(unit) !== AUD);
    const out = new Uint8Array(kept.reduce((total, unit) => total + 4 + unit.length, 0));
    let at = 0;
    for (const unit of kept) {
        out[at] = unit.length >>> 24;
        out[at + 1] = (unit.length >>> 16) & 0xff;
        out[at + 2] = (unit.length >>> 8) & 0xff;
        out[at + 3] = unit.length & 0xff;
        out.set(unit, at + 4);
        at += 4 + unit.length;
    }
    return out;
};

const sameBytes = (one: Uint8Array, other: Uint8Array): boolean => one.length === other.length && one.every((byte, at) => byte === other[at]);

// One access unit as its decoder is to be fed it.
export interface AvcUnit {
    readonly data: Uint8Array;
    // Set when the decoder must be configured before this unit: a decoder not configured yet, or a keyframe whose
    // parameter sets differ from the ones it has. `description` is absent for a stream that carried none, which then
    // stays Annex B, as every stream was before.
    readonly configure?: { readonly description?: Uint8Array };
}

export interface AvcInput {
    // `fresh`: the decoder has no configuration yet (just built, or rebuilt after a failure).
    readonly take: (annexB: Uint8Array, key: boolean, fresh: boolean) => AvcUnit;
}

// One decoder's input: the record it was last configured with, and every unit rewritten to match it.
export const avcInput = (): AvcInput => {
    let description: Uint8Array | undefined;
    return {
        take: (annexB, key, fresh) => {
            const units = nalUnits(annexB);
            const next = key ? avcDescription(units.filter((unit) => typeOf(unit) === SPS), units.filter((unit) => typeOf(unit) === PPS)) : undefined;
            let configure: AvcUnit[`configure`];
            if (fresh) {
                // A keyframe without parameter sets (none castd sends) is read with the ones the last decoder had.
                description = next ?? description;
                configure = description === undefined ? {} : { description };
            } else if (next !== undefined && (description === undefined || !sameBytes(next, description))) {
                description = next;
                configure = { description };
            }
            const data = description === undefined || units.length === 0 ? annexB : lengthPrefixed(units);
            return configure === undefined ? { data } : { data, configure };
        },
    };
};
