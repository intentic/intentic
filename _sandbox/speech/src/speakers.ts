// Who spoke, as a listener hears it (listen.ts): each final segment's voice embedding (speaker-embedding.ts) is compared
// with every voice heard so far, joins the closest when it is close enough, and is a new voice, the next `S<n>`, when it
// is not. A voice's centre moves with each segment that joins it, weighted by how long the segment was.

/* TUNED ON REAL VOICES (2026-12-01), with the CAM++ model this package pins, on segments the listener's own detector
   cut. Obama's 5½-minute school speech is one voice: compared one segment against another, the same voice scored from
   0.27 up (half of the pairs over 0.67); against the centre of his segments so far, 0.38 to 0.93, and under 0.6 only on
   three segments of 1.1 to 1.7 s. A real two-person interview scored 0.57 for the second voice against the first's
   centre, and 0.81 to 0.93 for each voice against its own. So a voice joins at 0.6, and a segment too short to trust
   (under NEW_VOICE_MS) never starts a voice of its own: on the speech, 0.6 alone split Obama into four voices; with the
   two-second floor he stayed one, and the interview stayed two with each segment labelled right. A segment holding both
   voices (a turn taken with no pause between) is labelled as one of them. */
export const SAME_VOICE = 0.6;
const NEW_VOICE_MS = 2000;
// Shorter than this, a segment says too little about its voice to embed at all: it keeps the last speaker.
export const MIN_VOICE_MS = 1000;
// A long segment counts for this much at most, so one monologue does not pin its voice's centre for good.
const WEIGHT_CAP_MS = 10_000;

export interface Speakers {
    /** The label for a segment's voice, `undefined` until anyone has been heard long enough to tell. */
    readonly label: (embedding: Float32Array | undefined, durationMs: number) => string | undefined;
}

export const createSpeakers = (): Speakers => {
    const voices: Float32Array[] = [];
    let last: string | undefined;

    const closest = (embedding: Float32Array) => {
        let index = -1;
        let score = -Infinity;
        voices.forEach((centre, at) => {
            let dot = 0;
            let norm = 0;
            for (let dim = 0; dim < centre.length; dim += 1) {
                const value = centre[dim] ?? 0;
                dot += value * (embedding[dim] ?? 0);
                norm += value * value;
            }
            const cosine = norm === 0 ? 0 : dot / Math.sqrt(norm);
            if (cosine > score) {
                score = cosine;
                index = at;
            }
        });
        return { index, score };
    };

    return {
        label: (embedding, durationMs) => {
            if (embedding === undefined || embedding.length === 0 || durationMs < MIN_VOICE_MS) {
                return last;
            }
            const weight = Math.min(durationMs, WEIGHT_CAP_MS) / 1000;
            const { index, score } = closest(embedding);
            const centre = voices[index];
            if (centre !== undefined && (score >= SAME_VOICE || durationMs < NEW_VOICE_MS)) {
                for (let dim = 0; dim < centre.length; dim += 1) {
                    centre[dim] = (centre[dim] ?? 0) + (embedding[dim] ?? 0) * weight;
                }
                last = `S${index + 1}`;
                return last;
            }
            voices.push(embedding.map((value) => value * weight));
            last = `S${voices.length}`;
            return last;
        },
    };
};
