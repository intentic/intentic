// H.264 as every browser's decoder takes it: castd's Annex B access units rewritten to AVCC, and the avcC record of
// the parameter sets a keyframe carries, which WebKitGTK's decoder needs and Chromium's takes as well.
import { avcDescription, avcInput, lengthPrefixed, nalUnits } from "./avcc";

const aud = [0x09, 0xf0];
const sps = [0x67, 0x42, 0xc0, 0x28, 0xda, 0x02, 0x80, 0xbf, 0xe5, 0xc0, 0x44];
const pps = [0x68, 0xce, 0x0f, 0xc8];
// An emulation-prevention byte (00 00 03) inside the slice, which no start code search may cut at.
const idr = [0x65, 0x88, 0x84, 0x00, 0x00, 0x03, 0x00, 0x21];
const slice = [0x41, 0x9a, 0x02, 0x04];

// Units behind start codes as x264 writes them: four bytes before the first, three before the rest, and a zero byte
// trailing one of them, which belongs to no unit.
const annexB = (...units: number[][]): Uint8Array =>
    new Uint8Array(units.flatMap((unit, at) => [...(at === 0 ? [0, 0, 0, 1] : [0, 0, 1]), ...unit, ...(at === 1 ? [0] : [])]));

const avcc = (...units: number[][]): Uint8Array => new Uint8Array(units.flatMap((unit) => [0, 0, 0, unit.length, ...unit]));

const record = (spsUnit = sps, ppsUnit = pps): number[] => [1, spsUnit[1]!, spsUnit[2]!, spsUnit[3]!, 0xff, 0xe1, 0, spsUnit.length, ...spsUnit, 1, 0, ppsUnit.length, ...ppsUnit];

it("splits Annex B at its start codes, of either length, and nowhere inside a unit", () => {
    expect(nalUnits(annexB(aud, sps, pps, idr)).map((unit) => [...unit])).toEqual([aud, sps, pps, idr]);
    expect(nalUnits(new Uint8Array([1, 2, 3]))).toEqual([]);
    expect(nalUnits(new Uint8Array())).toEqual([]);
});

it("builds the avcC record of a stream's parameter sets, and none without both", () => {
    expect([...avcDescription([new Uint8Array(sps)], [new Uint8Array(pps)])!]).toEqual(record());
    expect(avcDescription([new Uint8Array(sps)], [])).toBeUndefined();
    expect(avcDescription([], [new Uint8Array(pps)])).toBeUndefined();
});

it("puts each unit behind its length, leaving the delimiter out", () => {
    expect(lengthPrefixed([aud, sps, idr].map((unit) => new Uint8Array(unit)))).toEqual(avcc(sps, idr));
});

it("configures a decoder at its first keyframe with that keyframe's parameter sets, and feeds every unit as AVCC", () => {
    const input = avcInput();
    const first = input.take(annexB(aud, sps, pps, idr), true, true);
    expect(first.configure).toEqual({ description: new Uint8Array(record()) });
    expect(first.data).toEqual(avcc(sps, pps, idr));
    const delta = input.take(annexB(aud, slice), false, false);
    expect(delta.configure).toBeUndefined();
    expect(delta.data).toEqual(avcc(slice));
    // The next keyframe repeats the same parameter sets: nothing to configure again.
    expect(input.take(annexB(aud, sps, pps, idr), true, false).configure).toBeUndefined();
});

it("configures the decoder again when a keyframe's parameter sets change", () => {
    const input = avcInput();
    input.take(annexB(sps, pps, idr), true, true);
    const level = [0x67, 0x42, 0xc0, 0x33, 0xda];
    expect(input.take(annexB(level, pps, idr), true, false).configure).toEqual({ description: new Uint8Array(record(level)) });
});

it("reads a rebuilt decoder's keyframe without parameter sets with the ones the stream had", () => {
    const input = avcInput();
    input.take(annexB(sps, pps, idr), true, true);
    expect(input.take(annexB(aud, idr), true, true)).toEqual({ data: avcc(idr), configure: { description: new Uint8Array(record()) } });
});

it("leaves a stream that carries no parameter sets in Annex B, as every stream was before", () => {
    const input = avcInput();
    const bytes = annexB(aud, idr);
    expect(input.take(bytes, true, true)).toEqual({ data: bytes, configure: {} });
    const opaque = new Uint8Array([7, 7, 7]);
    expect(input.take(opaque, false, false)).toEqual({ data: opaque });
});
