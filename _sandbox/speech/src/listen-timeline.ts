// A listener's sound as one run of 16 kHz samples (listen.ts): what was pushed, and the silence put in for time that passed
// with nothing sent, each sample at an offset counted from the first, with the wall time at the computer for any offset.
// It holds only what something may still read, from `held` on: the listener lets go of the rest as it is heard.

export const SAMPLE_RATE = 16_000;
const SAMPLES_PER_MS = SAMPLE_RATE / 1000;

interface Chunk {
    readonly at: number;
    readonly samples: Float32Array;
    // Put in for time that passed with nothing sent, rather than sound the computer played.
    readonly silent: boolean;
}

// Where an offset is on the computer's clock: from here on, one sample is 1/16 ms after the last. `jumpMs` is how far the
// clock moved past where the samples before it ended: time that passed with nothing pushed.
interface Anchor {
    readonly at: number;
    readonly wallMs: number;
    readonly jumpMs: number;
}

export interface Timeline {
    /** The offset after the last sample: everything before it has been pushed or put in. */
    readonly end: () => number;
    /** The first offset still held. */
    readonly held: () => number;
    /** Appends samples whose first was at `wallMs` at the computer, and answers the offset they start at. */
    readonly append: (samples: Float32Array, wallMs: number, silent: boolean) => number;
    /** The samples in `[from, to)`, a copy; from before `held` reads as silence. */
    readonly read: (from: number, to: number) => Float32Array;
    /** From `from`, how far the run of the same kind (sound or silence put in) goes, at most to `limit`. */
    readonly runAt: (from: number, limit: number) => { readonly silent: boolean; readonly end: number };
    /** Wall time at the computer of an offset, in ms. */
    readonly wallAt: (at: number) => number;
    /** Lets go of every chunk wholly before `before`. */
    readonly release: (before: number) => void;
    /** The quietest point in `[from, to)`: the middle of the 100 ms with the least energy. */
    readonly quietest: (from: number, to: number) => number;
    /**
     * `[start - before, end + after)`, kept to the flow of sound `[start, end)` belongs to: it reaches across no place the
     * clock jumped by `jumpMs` or more, where the samples on the far side were played at another time.
     */
    readonly padded: (start: number, end: number, before: number, after: number, jumpMs: number) => { readonly start: number; readonly end: number };
}

// The last anchor at or before `at`; anchors are in offset order.
const anchorFor = (anchors: readonly Anchor[], at: number): Anchor | undefined => {
    let low = 0;
    let high = anchors.length - 1;
    let found: Anchor | undefined;
    while (low <= high) {
        const middle = (low + high) >> 1;
        const anchor = anchors[middle];
        if (anchor !== undefined && anchor.at <= at) {
            found = anchor;
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }
    return found ?? anchors[0];
};

const FRAME = SAMPLE_RATE / 10;

export const createTimeline = (): Timeline => {
    const chunks: Chunk[] = [];
    const anchors: Anchor[] = [];
    let end = 0;
    let held = 0;

    const wallAt = (at: number): number => {
        const anchor = anchorFor(anchors, at);
        return anchor === undefined ? 0 : anchor.wallMs + (at - anchor.at) / SAMPLES_PER_MS;
    };

    const read = (from: number, to: number): Float32Array => {
        const out = new Float32Array(Math.max(0, to - from));
        for (const chunk of chunks) {
            const chunkEnd = chunk.at + chunk.samples.length;
            if (chunkEnd <= from || chunk.at >= to) {
                continue;
            }
            const start = Math.max(from, chunk.at);
            out.set(chunk.samples.subarray(start - chunk.at, Math.min(to, chunkEnd) - chunk.at), start - from);
        }
        return out;
    };

    return {
        end: () => end,
        held: () => held,
        append: (samples, wallMs, silent) => {
            const at = end;
            // An anchor only where the clock and the count part: a stream of back-to-back packets needs one.
            const jumpMs = anchors.length === 0 ? 0 : wallMs - wallAt(at);
            if (anchors.length === 0 || Math.abs(jumpMs) >= 1) {
                anchors.push({ at, wallMs, jumpMs });
            }
            if (samples.length > 0) {
                chunks.push({ at, samples, silent });
                end += samples.length;
            }
            return at;
        },
        read,
        runAt: (from, limit) => {
            const index = chunks.findIndex((chunk) => chunk.at + chunk.samples.length > from);
            const silent = chunks[index]?.silent ?? false;
            let runEnd = from;
            for (let next = Math.max(index, 0); next < chunks.length; next += 1) {
                const chunk = chunks[next];
                if (chunk === undefined || chunk.silent !== silent || runEnd >= limit) {
                    break;
                }
                runEnd = chunk.at + chunk.samples.length;
            }
            return { silent, end: Math.min(Math.max(runEnd, from), limit) };
        },
        wallAt,
        release: (before) => {
            while (chunks.length > 0 && (chunks[0]?.at ?? 0) + (chunks[0]?.samples.length ?? 0) <= before) {
                chunks.shift();
            }
            held = chunks[0]?.at ?? end;
            // Keep the last anchor at or before what is still held, so its offsets still have a clock.
            while (anchors.length > 1 && (anchors[1]?.at ?? Infinity) <= held) {
                anchors.shift();
            }
        },
        padded: (start, stop, before, after, jumpMs) => {
            let from = start - before;
            let to = stop + after;
            for (const anchor of anchors) {
                if (Math.abs(anchor.jumpMs) < jumpMs) {
                    continue;
                }
                // A jump inside the stretch is where its sound began: the detector's lead-in reached back past it.
                if (anchor.at > from && anchor.at < stop) {
                    from = anchor.at;
                } else if (anchor.at >= stop && anchor.at < to) {
                    to = anchor.at;
                }
            }
            return { start: from, end: to };
        },
        quietest: (from, to) => {
            const samples = read(from, to);
            let best = from + Math.floor((to - from) / 2);
            let least = Infinity;
            for (let at = 0; at + FRAME <= samples.length; at += FRAME / 2) {
                let energy = 0;
                for (let index = at; index < at + FRAME; index += 1) {
                    energy += (samples[index] ?? 0) ** 2;
                }
                if (energy < least) {
                    least = energy;
                    best = from + at + FRAME / 2;
                }
            }
            return best;
        },
    };
};
