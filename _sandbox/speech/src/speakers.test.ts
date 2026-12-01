import { createSpeakers, SAME_VOICE } from "./speakers.js";

/* Who spoke, over hand-made voices: unit vectors whose cosine with each other is whatever the test says, so the rules
   are read off directly. The threshold itself was tuned on real recordings (speakers.ts says how). */

const voice = (...values: number[]): Float32Array => {
    const norm = Math.hypot(...values);
    return Float32Array.from(values, (value) => value / norm);
};
const A = voice(1, 0, 0);
const B = voice(0, 1, 0);
const C = voice(0, 0, 1);
// A voice at exactly SAME_VOICE to A, and one just under it.
const NEAR_A = voice(SAME_VOICE, Math.sqrt(1 - SAME_VOICE ** 2), 0);
const BARELY_NOT_A = voice(SAME_VOICE - 0.01, 0, Math.sqrt(1 - (SAME_VOICE - 0.01) ** 2));

test("a new voice gets the next label, a known one keeps its own, and a short segment keeps the last speaker's", () => {
    const speakers = createSpeakers();
    // Nobody heard long enough yet: no label.
    expect(speakers.label(A, 900)).toBeUndefined();
    expect(speakers.label(A, 3000)).toBe("S1");
    expect(speakers.label(B, 3000)).toBe("S2");
    expect(speakers.label(A, 4000)).toBe("S1");
    // Under a second says too little to embed: whoever spoke last.
    expect(speakers.label(C, 500)).toBe("S1");
    expect(speakers.label(undefined, 5000)).toBe("S1");
    expect(speakers.label(B, 1500)).toBe("S2");
});

test("a voice joins at the threshold, and under it starts its own only when the segment is long enough to trust", () => {
    const speakers = createSpeakers();
    expect(speakers.label(A, 3000)).toBe("S1");
    expect(speakers.label(NEAR_A, 3000)).toBe("S1");

    // One to two seconds of a different voice is folded into the closest one known; two seconds of it is a voice.
    for (const [durationMs, expected] of [
        [1999, "S1"],
        [2000, "S2"],
    ] as const) {
        const other = createSpeakers();
        expect(other.label(A, 3000)).toBe("S1");
        expect(other.label(BARELY_NOT_A, durationMs)).toBe(expected);
    }
});

test("a voice's centre follows the segments that join it, weighted by length", () => {
    const speakers = createSpeakers();
    expect(speakers.label(A, 2000)).toBe("S1");
    // Long stretches of a voice at SAME_VOICE to A pull S1's centre towards it, so B (orthogonal to A, close to NEAR_A)
    // is S1's now, where it would have been a new voice against A alone.
    for (let index = 0; index < 5; index += 1) {
        expect(speakers.label(NEAR_A, 10_000)).toBe("S1");
    }
    expect(speakers.label(B, 3000)).toBe("S1");
    expect(speakers.label(C, 3000)).toBe("S2");
});
