import { createSegmenter, resampleTo16k, type Segmenter, TARGET_RATE, wavOf16k } from "./voiceAudio";

// A frame of constant-amplitude 16kHz samples: RMS of a constant signal IS the amplitude, so the segmenter's
// thresholds can be exercised with plain numbers.
const frame = (ms: number, amplitude: number): Float32Array => new Float32Array((ms / 1000) * TARGET_RATE).fill(amplitude);

describe(`resampleTo16k`, () => {
    it(`passes 16kHz input through untouched and decimates 48kHz 3:1`, () => {
        const already = new Float32Array([0.1, 0.2]);
        expect(resampleTo16k(already, TARGET_RATE)).toBe(already);
        expect(resampleTo16k(new Float32Array(4800), 48_000).length).toBe(1600);
    });

    it(`interpolates between input samples rather than snapping`, () => {
        // 32kHz → 16kHz: every output sample sits exactly between two inputs of a ramp, so it must read the mean.
        const ramp = Float32Array.from({ length: 8 }, (_, i) => i);
        const out = resampleTo16k(ramp, 32_000);
        expect(out[1]).toBeCloseTo(2);
        expect(out[2]).toBeCloseTo(4);
    });
});

describe(`wavOf16k`, () => {
    it(`frames samples as a 16kHz mono s16le RIFF that clamps hot input`, () => {
        const wav = new DataView(wavOf16k(new Float32Array([0.5, 2, -2])));
        expect(wav.byteLength).toBe(44 + 6);
        expect(String.fromCharCode(wav.getUint8(0), wav.getUint8(1), wav.getUint8(2), wav.getUint8(3))).toBe(`RIFF`);
        expect(wav.getUint16(22, true)).toBe(1); // mono
        expect(wav.getUint32(24, true)).toBe(TARGET_RATE);
        expect(wav.getUint16(34, true)).toBe(16); // bits per sample
        expect(wav.getUint32(40, true)).toBe(6); // data bytes
        expect(wav.getInt16(44, true)).toBe(16_384); // 0.5 scaled
        expect(wav.getInt16(46, true)).toBe(32_767); // clamped, not wrapped
        expect(wav.getInt16(48, true)).toBe(-32_767);
    });
});

describe(`createSegmenter`, () => {
    it(`reports the frame's level and never opens a segment on room tone`, () => {
        const utterances: Float32Array[] = [];
        const segmenter = createSegmenter((samples) => utterances.push(samples));
        for (let i = 0; i < 50; i += 1) {
            expect(segmenter.push(frame(100, 0.001))).toBeCloseTo(0.001);
        }
        expect(utterances).toEqual([]);
    });

    it(`closes an utterance on the silence pause, with the pre-roll kept and the dead tail trimmed`, () => {
        const utterances: Float32Array[] = [];
        const segmenter = createSegmenter((samples) => utterances.push(samples));
        // Quiet room, then a sentence, then the "I'm done" pause.
        for (let i = 0; i < 4; i += 1) {
            segmenter.push(frame(100, 0.001));
        }
        for (let i = 0; i < 5; i += 1) {
            segmenter.push(frame(100, 0.1));
        }
        for (let i = 0; i < 15; i += 1) {
            segmenter.push(frame(100, 0.001));
        }
        expect(utterances.length).toBe(1);
        // 300ms pre-roll + 500ms speech + 250ms kept tail = 1050ms of audio; the other 1250ms of pause is gone.
        expect((utterances[0]?.length ?? 0) / TARGET_RATE).toBeCloseTo(1.05, 2);
    });

    it(`drops a blip shorter than real speech instead of feeding the model a cough`, () => {
        const utterances: Float32Array[] = [];
        const segmenter = createSegmenter((samples) => utterances.push(samples));
        segmenter.push(frame(100, 0.1));
        for (let i = 0; i < 16; i += 1) {
            segmenter.push(frame(100, 0.001));
        }
        expect(utterances).toEqual([]);
    });

    it(`cuts a monologue at the hard cap rather than growing past what the daemon accepts`, () => {
        const utterances: Float32Array[] = [];
        const segmenter = createSegmenter((samples) => utterances.push(samples), { maxUtteranceMs: 2000 });
        for (let i = 0; i < 30; i += 1) {
            segmenter.push(frame(100, 0.1));
        }
        expect(utterances.length).toBe(1);
        expect((utterances[0]?.length ?? 0) / TARGET_RATE).toBeCloseTo(2, 1);
    });

    it(`discard drops the in-flight segment: a mic turned off mid-sentence sends nothing`, () => {
        const utterances: Float32Array[] = [];
        const segmenter = createSegmenter((samples) => utterances.push(samples));
        for (let i = 0; i < 10; i += 1) {
            segmenter.push(frame(100, 0.1));
        }
        segmenter.discard();
        for (let i = 0; i < 16; i += 1) {
            segmenter.push(frame(100, 0.001));
        }
        expect(utterances).toEqual([]);
    });

    it(`streams a segment as it is spoken: the pre-roll as it opens, each frame after, then the trimmed whole`, () => {
        const said: string[] = [];
        let ended: Float32Array | undefined;
        const segmenter = createSegmenter({
            begin: (opening) => said.push(`begin ${opening.length / TARGET_RATE}s`),
            audio: () => said.push(`audio`),
            end: (samples) => {
                ended = samples;
                said.push(`end`);
            },
            drop: () => said.push(`drop`),
        });
        for (let i = 0; i < 4; i += 1) {
            segmenter.push(frame(100, 0.001));
        }
        for (let i = 0; i < 5; i += 1) {
            segmenter.push(frame(100, 0.1));
        }
        for (let i = 0; i < 15; i += 1) {
            segmenter.push(frame(100, 0.001));
        }
        // 300 ms of pre-roll plus the opening frame, then the other 4 voiced frames and 15 quiet ones until the pause.
        expect(said[0]).toBe(`begin 0.4s`);
        expect(said.filter((event) => event === `audio`)).toHaveLength(19);
        expect(said.at(-1)).toBe(`end`);
        expect((ended?.length ?? 0) / TARGET_RATE).toBeCloseTo(1.05, 2);
    });

    it(`says a blip and a segment discarded mid-speech are dropped, never ended`, () => {
        const said: string[] = [];
        const segmenter = createSegmenter({ begin: () => said.push(`begin`), end: () => said.push(`end`), drop: () => said.push(`drop`) });
        segmenter.push(frame(100, 0.1));
        for (let i = 0; i < 16; i += 1) {
            segmenter.push(frame(100, 0.001));
        }
        segmenter.push(frame(100, 0.1));
        segmenter.discard();
        // Discarding while idle drops nothing: there is no segment.
        segmenter.discard();
        expect(said).toEqual([`begin`, `drop`, `begin`, `drop`]);
    });
});

// A microphone left open: the bars follow the room.
describe(`an adaptive segmenter`, () => {
    // 100 ms frames, `ms` of them at `level`.
    const feed = (segmenter: Segmenter, ms: number, level: number, muffled = false): void => {
        for (let at = 0; at < ms; at += 100) {
            segmenter.push(new Float32Array(1600).fill(level), muffled);
        }
    };
    const standing = () => {
        const said: string[] = [];
        const segmenter = createSegmenter(
            { begin: (opening) => said.push(`begin ${opening.length}`), end: () => said.push(`end`), drop: () => said.push(`drop`) },
            { adaptive: true, silenceMs: 700, prerollMs: 400 },
        );
        return { segmenter, said };
    };

    test(`a quiet voice in a still room opens a phrase the fixed bar never heard`, () => {
        const { segmenter, said } = standing();
        feed(segmenter, 3000, 0.0005);
        feed(segmenter, 600, 0.009);
        feed(segmenter, 700, 0.0005);
        expect(said).toEqual([expect.stringContaining(`begin`), `end`]);
    });

    test(`a steady hum stops counting as speech, and a voice over it still opens a phrase`, () => {
        const { segmenter, said } = standing();
        feed(segmenter, 20_000, 0.02);
        const before = said.length;
        expect(said.at(-1)).toMatch(/end|drop/u);
        feed(segmenter, 10_000, 0.02);
        expect(said).toHaveLength(before);
        feed(segmenter, 600, 0.15);
        expect(said.at(-1)).toMatch(/begin/u);
    });

    test(`a long sentence with its ordinary gaps does not raise the bar over itself`, () => {
        const { segmenter, said } = standing();
        feed(segmenter, 1000, 0.001);
        for (let at = 0; at < 20; at += 1) {
            feed(segmenter, 800, 0.05);
            feed(segmenter, 200, 0.002);
        }
        expect(said).toHaveLength(1);
    });

    test(`what plays over the microphone opens nothing, and speech begun under it is kept`, () => {
        const { segmenter, said } = standing();
        feed(segmenter, 1000, 0.001);
        feed(segmenter, 300, 0.1, true);
        expect(said).toEqual([]);
        feed(segmenter, 300, 0.1);
        // The 400 ms before it, sound and all, and the frame that opened it.
        expect(said).toEqual([`begin ${5 * 1600}`]);
    });
});
